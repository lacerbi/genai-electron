/**
 * Real-filesystem dependency-cache integration coverage.
 */

import { jest } from '@jest/globals';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import {
  copyFile,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import * as tar from 'tar';
import type { BinaryManagerConfig } from '../../src/managers/BinaryManager.js';
import type { BinaryProgressEvent } from '../../src/types/index.js';

interface DownloadOptions {
  url: string;
  destination: string;
  onProgress?: (downloaded: number, total: number) => void;
}

const fixtureArchives = new Map<string, string>();
const mockDownload = jest.fn();

async function copyFixtureArchive(options: DownloadOptions): Promise<void> {
  const source = fixtureArchives.get(options.url);
  if (!source) {
    throw new Error(`No fixture archive configured for ${options.url}`);
  }

  await copyFile(source, options.destination);
  const { size } = await stat(source);
  options.onProgress?.(size, size);
}

class MockDownloader {
  download = mockDownload;
  cancel = jest.fn();
  downloading = false;
}

jest.unstable_mockModule('../../src/download/Downloader.js', () => ({
  Downloader: MockDownloader,
}));

type MockChildProcess = EventEmitter & {
  stdout: EventEmitter;
  stderr: EventEmitter;
  killed: boolean;
  kill: ReturnType<typeof jest.fn>;
};

const mockSpawn = jest.fn();
let requireRuntimeBesideCommand = false;
/** A library without which the fixture binary does not start, as with a real one. */
let requiredLibrary: string | undefined;

function createSuccessfulChildProcess(command: string): MockChildProcess {
  const starts = !requiredLibrary || existsSync(path.join(path.dirname(command), requiredLibrary));
  if (requireRuntimeBesideCommand) {
    expect(readFileSync(path.join(path.dirname(command), 'runtime.dll'), 'utf8')).toBe(
      'runtime fixture\n'
    );
  }

  const child = new EventEmitter() as MockChildProcess;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = false;
  child.kill = jest.fn(() => {
    child.killed = true;
    return true;
  });

  setImmediate(() => {
    if (starts) child.stdout.emit('data', Buffer.from('version 1.0\n'));
    else child.stderr.emit('data', Buffer.from('error while loading shared libraries\n'));
    child.emit('exit', starts ? 0 : 127, null);
  });

  return child;
}

jest.unstable_mockModule('child_process', () => ({
  exec: jest.fn(),
  spawn: mockSpawn,
}));

const binaryRoots = {
  llama: '',
  diffusion: '',
};

jest.unstable_mockModule('../../src/config/paths.js', () => ({
  PATHS: {
    binaries: binaryRoots,
  },
  getBinaryPath: (type: keyof typeof binaryRoots, binaryName: string) =>
    path.join(binaryRoots[type], process.platform === 'win32' ? `${binaryName}.exe` : binaryName),
}));

const { BinaryManager } = await import('../../src/managers/BinaryManager.js');

async function sha256(filePath: string): Promise<string> {
  return createHash('sha256')
    .update(await readFile(filePath))
    .digest('hex');
}

describe('BinaryManager dependency cache integration', () => {
  let tempRoot: string;
  let mainArchivePath: string;
  let dependencyArchivePath: string;
  let mainChecksum: string;
  let dependencyChecksum: string;

  const mainUrl = 'fixture://llama-main.zip';
  const dependencyUrl = 'fixture://runtime-original.zip';
  const movedDependencyUrl = 'fixture://runtime-moved.zip';
  const dependencyDescription = 'Runtime fixture';
  const serverFilename = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';

  beforeEach(() => {
    requireRuntimeBesideCommand = false;
    requiredLibrary = undefined;
    mockDownload.mockClear();
    mockDownload.mockImplementation(copyFixtureArchive);
    mockSpawn.mockImplementation(createSuccessfulChildProcess);
  });

  beforeAll(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'genai-binary-cache-test-'));
    binaryRoots.llama = path.join(tempRoot, 'binaries', 'llama');
    binaryRoots.diffusion = path.join(tempRoot, 'binaries', 'diffusion');
    await mkdir(binaryRoots.llama, { recursive: true });

    mainArchivePath = path.join(tempRoot, 'main.zip');
    const mainArchive = new AdmZip();
    mainArchive.addFile(serverFilename, Buffer.from('binary fixture\n'));
    await mainArchive.writeZipPromise(mainArchivePath);

    dependencyArchivePath = path.join(tempRoot, 'runtime.zip');
    const dependencyArchive = new AdmZip();
    dependencyArchive.addFile('runtime.dll', Buffer.from('runtime fixture\n'));
    await dependencyArchive.writeZipPromise(dependencyArchivePath);

    mainChecksum = await sha256(mainArchivePath);
    dependencyChecksum = await sha256(dependencyArchivePath);
    fixtureArchives.set(mainUrl, mainArchivePath);
    fixtureArchives.set(dependencyUrl, dependencyArchivePath);
    fixtureArchives.set(movedDependencyUrl, dependencyArchivePath);
  });

  afterAll(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('persists a manifest and reuses its installed dependency across manager instances', async () => {
    const firstProgress: BinaryProgressEvent[] = [];
    const baseConfig: BinaryManagerConfig = {
      type: 'llama',
      binaryName: 'llama-server',
      platformKey: 'integration-test',
      variants: [
        {
          type: 'cpu',
          url: mainUrl,
          checksum: mainChecksum,
          dependencies: [
            {
              url: dependencyUrl,
              checksum: dependencyChecksum,
              description: dependencyDescription,
            },
          ],
        },
      ],
      onProgress: (event) => firstProgress.push(event),
    };

    const firstManager = new BinaryManager(baseConfig);
    const binaryPath = await firstManager.ensureBinary();
    const manifestPath = path.join(binaryRoots.llama, '.deps.json');
    const runtimePath = path.join(binaryRoots.llama, 'runtime.dll');

    expect(mockDownload.mock.calls.map(([options]) => options.url)).toEqual([
      dependencyUrl,
      mainUrl,
    ]);
    expect(firstProgress).toContainEqual(
      expect.objectContaining({ phase: 'extracting', file: dependencyDescription })
    );
    expect(firstProgress).toContainEqual({ phase: 'finalizing', file: dependencyDescription });
    expect(firstProgress).toContainEqual({ phase: 'finalizing', file: 'binary' });
    expect(firstProgress).toContainEqual({ phase: 'installing', file: 'binary' });
    await expect(readFile(runtimePath, 'utf8')).resolves.toBe('runtime fixture\n');

    const firstManifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
      version: number;
      dependencies: Array<{ url: string; checksum: string; files: string[] }>;
    };
    expect(firstManifest).toEqual({
      version: 1,
      dependencies: [
        {
          url: dependencyUrl,
          checksum: dependencyChecksum,
          files: ['runtime.dll'],
        },
      ],
    });

    // Force main-binary reprovisioning while preserving the installed
    // dependency and manifest, mirroring a version-change replacement.
    await rm(binaryPath);
    mockDownload.mockClear();
    mockSpawn.mockClear();
    requireRuntimeBesideCommand = true;
    const secondProgress: BinaryProgressEvent[] = [];

    const secondManager = new BinaryManager({
      ...baseConfig,
      variants: [
        {
          ...baseConfig.variants[0]!,
          dependencies: [
            {
              url: movedDependencyUrl,
              checksum: dependencyChecksum,
              description: dependencyDescription,
            },
          ],
        },
      ],
      onProgress: (event) => secondProgress.push(event),
    });

    await expect(secondManager.ensureBinary()).resolves.toBe(binaryPath);

    expect(mockDownload.mock.calls.map(([options]) => options.url)).toEqual([mainUrl]);
    expect(secondProgress).not.toContainEqual(
      expect.objectContaining({ phase: 'extracting', file: dependencyDescription })
    );
    expect(secondProgress).not.toContainEqual({ phase: 'finalizing', file: dependencyDescription });
    expect(secondProgress).toContainEqual({ phase: 'finalizing', file: 'binary' });
    expect(secondProgress).toContainEqual({ phase: 'installing', file: 'binary' });
    expect(mockSpawn).toHaveBeenCalledTimes(1);
    await expect(readFile(runtimePath, 'utf8')).resolves.toBe('runtime fixture\n');

    const secondManifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
      dependencies: Array<{ url: string }>;
    };
    expect(secondManifest.dependencies).toEqual([
      expect.objectContaining({ url: movedDependencyUrl }),
    ]);
    expect((await readdir(binaryRoots.llama)).filter((file) => file.endsWith('.tmp'))).toEqual([]);
  }, 15_000);

  // Windows lets only some users create symbolic links, and its releases are ZIP files without any.
  const describeOnUnix = process.platform === 'win32' ? describe.skip : describe;
  describeOnUnix('library links of a Unix release', () => {
    const url = 'fixture://llama-unix.tar.gz';
    const goneTarget = '/gone/llama-server.cpu.extract/llama-b1/libllama.so.0.0.1';
    let checksum: string;
    let library: string;
    let previousRoot: string;

    beforeAll(async () => {
      const release = path.join(tempRoot, 'unix', 'llama-b1');
      const archivePath = path.join(tempRoot, 'unix.tar.gz');
      await mkdir(path.join(release, 'backends'), { recursive: true });
      await writeFile(path.join(release, 'llama-server'), 'binary fixture\n', { mode: 0o755 });
      await writeFile(path.join(release, 'libllama.so.0.0.1'), 'library fixture\n');
      await symlink('libllama.so.0.0.1', path.join(release, 'libllama.so.0'));
      await writeFile(path.join(release, 'backends', 'libcpu.so.1'), 'backend fixture\n');
      await symlink('libcpu.so.1', path.join(release, 'backends', 'libcpu.so'));
      await tar.c({ file: archivePath, cwd: path.dirname(release), gzip: true }, ['llama-b1']);
      fixtureArchives.set(url, archivePath);
      checksum = await sha256(archivePath);
    });

    beforeEach(async () => {
      previousRoot = binaryRoots.llama;
      binaryRoots.llama = await mkdtemp(path.join(tempRoot, 'binaries', 'llama-unix-'));
      library = path.join(binaryRoots.llama, 'libllama.so.0');
      requiredLibrary = 'libllama.so.0';
      await install();
      mockDownload.mockClear();
      mockSpawn.mockClear();
    });

    afterEach(() => {
      binaryRoots.llama = previousRoot;
    });

    const install = (): Promise<string> =>
      new BinaryManager({
        type: 'llama',
        binaryName: 'llama-server',
        platformKey: 'integration-test-unix',
        variants: [{ type: 'cpu', url, checksum }],
      }).ensureBinary();

    /** Versions up to 0.26.0 left links to the extraction directory, and a cache without this field. */
    const breakLikeAnOldVersion = async (link: string, target: string): Promise<void> => {
      await rm(link);
      await symlink(target, link);
      const cachePath = path.join(binaryRoots.llama, '.validation.json');
      const cache = JSON.parse(await readFile(cachePath, 'utf8')) as Record<string, unknown>;
      expect(cache.linksValidated).toBe(true);
      delete cache.linksValidated;
      await writeFile(cachePath, JSON.stringify(cache));
    };

    it('keeps the links, and uses an intact install as it is', async () => {
      await expect(readFile(library, 'utf8')).resolves.toBe('library fixture\n');
      await expect(readlink(library)).resolves.toBe('libllama.so.0.0.1');

      await install();
      expect(mockSpawn).not.toHaveBeenCalled();
      expect(mockDownload).not.toHaveBeenCalled();
    });

    it('replaces an install in which an old version broke the links', async () => {
      await breakLikeAnOldVersion(library, goneTarget);

      await install();
      expect(mockDownload).toHaveBeenCalledTimes(1);
      await expect(readlink(library)).resolves.toBe('libllama.so.0.0.1');
      await expect(readFile(library, 'utf8')).resolves.toBe('library fixture\n');
    });

    it('finds a broken link in a subdirectory', async () => {
      const backend = path.join(binaryRoots.llama, 'backends', 'libcpu.so');
      requiredLibrary = path.join('backends', 'libcpu.so');
      await breakLikeAnOldVersion(backend, goneTarget);

      await install();
      expect(mockDownload).toHaveBeenCalledTimes(1);
      await expect(readFile(backend, 'utf8')).resolves.toBe('backend fixture\n');
    });

    it('is not misled by an extraction directory that was left behind', async () => {
      const extracted = path.join(binaryRoots.llama, 'llama-server.cpu.extract');
      await mkdir(extracted);
      await writeFile(path.join(extracted, 'libllama.so.0.0.1'), 'library fixture\n');
      await breakLikeAnOldVersion(library, path.join(extracted, 'libllama.so.0.0.1'));

      await install();
      expect(existsSync(extracted)).toBe(false);
      await expect(readlink(library)).resolves.toBe('libllama.so.0.0.1');
      await expect(readFile(library, 'utf8')).resolves.toBe('library fixture\n');
    });

    it('tests an install only once because of a broken link that the server does not need', async () => {
      const backend = path.join(binaryRoots.llama, 'backends', 'libcpu.so');
      await breakLikeAnOldVersion(backend, goneTarget);

      await install();
      expect(mockSpawn).toHaveBeenCalledTimes(1);
      await install();
      expect(mockSpawn).toHaveBeenCalledTimes(1);
      expect(mockDownload).not.toHaveBeenCalled();
    });
  });
});
