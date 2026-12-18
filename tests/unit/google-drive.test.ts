import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoxGeometry, BufferAttribute, BufferGeometry } from 'three';
import { GoogleDriveClient, readDriveBinding } from '../../src/core/google-drive';
import { DriveError } from '../../src/core/google-auth';
import { readSceneFile, sceneFileBlob } from '../../src/core/scene-file';
import type { SceneDocument } from '../../src/core/types';

const file = { id: 'scene-1', name: 'Assembly.kitbash', version: '2' };
const binding = { id: file.id, version: '1', pendingWriteId: 'write-1' };
const session = 'https://www.googleapis.com/upload/drive/v3/files/scene-1?upload_id=test';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const init = () => new Response(null, { status: 200, headers: { Location: session } });
const scene = (geometry: BufferGeometry = new BoxGeometry(1, 2, 3)): SceneDocument => ({
  name: 'Assembly',
  parts: [
    {
      id: 'part',
      name: 'Box',
      geometry,
      position: [4, 5, 6],
      quaternion: [0, 0, 0, 1],
      scale: [1, 1, 1],
      source: 'test',
      color: '#abcdef',
      visible: true,
      locked: false,
    },
  ],
  joints: [],
});
const client = () =>
  new GoogleDriveClient(
    () => 'test-access-token',
    async () => {
      throw new DriveError('Reconnect', 'auth');
    },
  );
const signal = () => new AbortController().signal;
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Google Drive scene files', () => {
  it('updates the same file with a complete portable scene, including its name and geometry', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json({ ...file, version: '1' }))
      .mockResolvedValueOnce(init())
      .mockResolvedValueOnce(json(file));
    vi.stubGlobal('fetch', fetcher);
    const document = scene();
    const progress = vi.fn();
    expect(await client().save(document, binding, signal(), progress)).toEqual(file);
    const [url, request] = fetcher.mock.calls[1] as [string, RequestInit];
    expect(url).toContain('/files/scene-1?uploadType=resumable');
    expect(request.method).toBe('PATCH');
    expect(new Headers(request.headers).get('Authorization')).toBe('Bearer test-access-token');
    expect(JSON.parse(request.body as string)).toMatchObject({
      name: 'Assembly.kitbash',
      appProperties: { kitbasher: 'scene', kitbasherWrite: 'write-1', kitbasherName: 'Assembly' },
    });
    const uploaded = await readSceneFile(fetcher.mock.calls[2][1].body as Blob);
    expect(uploaded.parts[0].position).toEqual([4, 5, 6]);
    expect(uploaded.parts[0].geometry.getAttribute('position').count).toBe(24);
    expect(progress).toHaveBeenLastCalledWith(1);
  });

  it('uses a reserved id to create a scene and recognizes its own upload after a lost response', async () => {
    const document = scene();
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json({}, 404))
      .mockResolvedValueOnce(init())
      .mockResolvedValueOnce(json(file))
      .mockResolvedValueOnce(json({ ...file, appProperties: { kitbasherWrite: 'write-1' } }))
      .mockResolvedValueOnce(new Response(await sceneFileBlob(document)))
      .mockResolvedValueOnce(json(file));
    vi.stubGlobal('fetch', fetcher);
    const pending = { ...binding, version: null };
    await client().save(document, pending, signal(), () => {});
    expect(fetcher.mock.calls[1][1].method).toBe('POST');
    expect(JSON.parse(fetcher.mock.calls[1][1].body).id).toBe(file.id);
    await client().save(document, pending, signal(), () => {});
    expect(fetcher.mock.calls[4][0]).toContain('alt=media');
    expect(fetcher).toHaveBeenCalledTimes(6);
  });

  it('refuses to overwrite a remotely changed file or recreate a removed existing file', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json(file))
      .mockResolvedValueOnce(new Response('different remote bytes'))
      .mockResolvedValueOnce(json(file))
      .mockResolvedValueOnce(json({}, 404));
    vi.stubGlobal('fetch', fetcher);
    await expect(client().save(scene(), binding, signal(), () => {})).rejects.toMatchObject({
      kind: 'conflict',
    });
    await expect(client().save(scene(), binding, signal(), () => {})).rejects.toMatchObject({
      status: 404,
    });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it('allows metadata-only version changes using the last saved content checksum', async () => {
    const md5Checksum = 'a'.repeat(32);
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json({ ...file, version: '50', md5Checksum }))
      .mockResolvedValueOnce(init())
      .mockResolvedValueOnce(json({ ...file, version: '51' }));
    vi.stubGlobal('fetch', fetcher);
    await client().save(scene(), { ...binding, md5Checksum }, signal(), () => {});
    expect(fetcher.mock.calls[1][1].method).toBe('PATCH');
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('compares old recovery records with the actual cloud bytes before reporting a conflict', async () => {
    const document = scene();
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json(file))
      .mockResolvedValueOnce(new Response(await sceneFileBlob(document)))
      .mockResolvedValueOnce(json(file));
    vi.stubGlobal('fetch', fetcher);
    expect(await client().save(document, binding, signal(), () => {})).toEqual(file);
    expect(fetcher.mock.calls.every(([, init]) => !init.method)).toBe(true);
  });

  it('checks for changes on both sides of a page boundary and at the end of the file', async () => {
    const document = scene(new BoxGeometry(1, 2, 3, 96, 96, 96));
    const bytes = new Uint8Array(await (await sceneFileBlob(document)).arrayBuffer());
    const page = 1024 * 1024;
    expect(bytes.length).toBeGreaterThan(page + 1);
    for (const at of [0, page - 1, page, bytes.length - 1]) {
      bytes[at] ^= 1;
      const fetcher = vi
        .fn()
        .mockResolvedValueOnce(json(file))
        .mockResolvedValueOnce(new Response(bytes))
        .mockResolvedValueOnce(json(file));
      vi.stubGlobal('fetch', fetcher);
      await expect(client().save(document, binding, signal(), () => {})).rejects.toMatchObject({
        kind: 'conflict',
        file,
      });
      expect(fetcher).toHaveBeenCalledTimes(3);
      expect(fetcher.mock.calls.every(([, init]) => !init.method)).toBe(true);
      bytes[at] ^= 1;
    }
  });

  it('does not trust a preserved upload marker if an external editor changed the bytes', async () => {
    const changed = { ...file, appProperties: { kitbasherWrite: binding.pendingWriteId } };
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json(changed))
      .mockResolvedValueOnce(new Response('external changes'))
      .mockResolvedValueOnce(json(changed));
    vi.stubGlobal('fetch', fetcher);
    await expect(client().save(scene(), binding, signal(), () => {})).rejects.toMatchObject({
      kind: 'conflict',
      file: changed,
    });
  });

  it('renames the file through metadata alone, without uploading the scene', async () => {
    const md5Checksum = 'c'.repeat(32);
    const renamed = { ...file, name: 'Renamed.kitbash', version: '3', md5Checksum };
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json({ ...file, md5Checksum }))
      .mockResolvedValueOnce(json(renamed));
    vi.stubGlobal('fetch', fetcher);
    expect(await client().rename('Renamed', { ...binding, md5Checksum }, signal())).toEqual(
      renamed,
    );
    const [url, request] = fetcher.mock.calls[1] as [string, RequestInit];
    expect(url).toMatch(/^https:\/\/www\.googleapis\.com\/drive\/v3\/files\/scene-1\?/);
    expect(request.method).toBe('PATCH');
    expect(JSON.parse(request.body as string)).toEqual({
      name: 'Renamed.kitbash',
      appProperties: { kitbasherName: 'Renamed' },
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('refuses to rename a file whose content changed elsewhere', async () => {
    const changed = { ...file, md5Checksum: 'd'.repeat(32) };
    const fetcher = vi.fn().mockResolvedValueOnce(json(changed));
    vi.stubGlobal('fetch', fetcher);
    await expect(
      client().rename('Renamed', { ...binding, md5Checksum: 'c'.repeat(32) }, signal()),
    ).rejects.toMatchObject({ kind: 'conflict', file: changed });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('clears the stored exact name when it is too long for a Drive app property', async () => {
    const md5Checksum = 'c'.repeat(32);
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json({ ...file, md5Checksum }))
      .mockResolvedValueOnce(json({ ...file, md5Checksum }));
    vi.stubGlobal('fetch', fetcher);
    await client().rename('x'.repeat(112), { ...binding, md5Checksum }, signal());
    expect(JSON.parse(fetcher.mock.calls[1][1].body).appProperties).toEqual({
      kitbasherName: null,
    });
  });

  it('opens a renamed scene under its Drive name', async () => {
    const document = await sceneFileBlob(scene());
    const open = async (remote: typeof file & { appProperties?: Record<string, string> }) => {
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValueOnce(json(remote))
          .mockResolvedValueOnce(new Response(document))
          .mockResolvedValueOnce(json(remote)),
      );
      return (await client().open(file.id)).scene.name;
    };
    expect(
      await open({ ...file, name: 'A-B.kitbash', appProperties: { kitbasherName: 'A/B' } }),
    ).toBe('A/B');
    expect(await open({ ...file, name: 'Renamed in Drive.kitbash' })).toBe('Renamed in Drive');
    expect(
      await open({ ...file, name: 'Assembly.kitbash', appProperties: { kitbasherName: 'Stale' } }),
    ).toBe('Assembly');
  });

  it('opens a stable scene when only metadata changes during download', async () => {
    const md5Checksum = 'b'.repeat(32);
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json({ ...file, md5Checksum }))
      .mockResolvedValueOnce(new Response(await sceneFileBlob(scene())))
      .mockResolvedValueOnce(json({ ...file, version: '50', md5Checksum }));
    vi.stubGlobal('fetch', fetcher);
    const opened = await client().open(file.id);
    expect(opened.scene.name).toBe('Assembly');
    expect(opened.file.version).toBe('50');
  });

  it('rejects a cloud version that changes while downloading', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json({ ...file, md5Checksum: 'a'.repeat(32) }))
      .mockResolvedValueOnce(new Response(await sceneFileBlob(scene())))
      .mockResolvedValueOnce(json({ ...file, version: '50', md5Checksum: 'b'.repeat(32) }));
    vi.stubGlobal('fetch', fetcher);
    await expect(client().open(file.id)).rejects.toMatchObject({ kind: 'conflict' });
  });

  it('renews once on HTTP 401 and retries the same request', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(json({ ids: ['new-id'] }));
    const refresh = vi.fn().mockResolvedValue('renewed');
    vi.stubGlobal('fetch', fetcher);
    expect(await new GoogleDriveClient(() => 'expired', refresh).allocateId()).toBe('new-id');
    expect(refresh).toHaveBeenCalledExactlyOnceWith('expired');
    expect(new Headers(fetcher.mock.calls[1][1].headers).get('Authorization')).toBe(
      'Bearer renewed',
    );
  });

  it('resumes at the server-acknowledged byte after an interrupted chunk', async () => {
    // Positions with nothing in common, so the packed file still spans more than one chunk.
    const positions = new Float32Array(1_200_000 * 3);
    for (let i = 0, seed = 1; i < positions.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
      positions[i] = seed / 2 ** 20;
    }
    const geometry = new BufferGeometry().setAttribute(
      'position',
      new BufferAttribute(positions, 3),
    );
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json({ ...file, version: '1' }))
      .mockResolvedValueOnce(init())
      .mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValueOnce(
        new Response(null, { status: 308, headers: { Range: 'bytes=0-262143' } }),
      )
      .mockResolvedValueOnce(
        new Response(null, { status: 308, headers: { Range: 'bytes=0-8650751' } }),
      )
      .mockResolvedValueOnce(json(file));
    vi.stubGlobal('fetch', fetcher);
    await client().save(scene(geometry), binding, signal(), () => {});
    const headers = (index: number) => new Headers(fetcher.mock.calls[index][1].headers);
    expect(headers(2).get('Content-Range')).toMatch(/^bytes 0-8388607\//);
    expect(headers(3).get('Content-Range')).toMatch(/^bytes \*\//);
    expect(headers(4).get('Content-Range')).toMatch(/^bytes 262144-8650751\//);
    expect(headers(5).get('Content-Range')).toMatch(/^bytes 8650752-/);
  });

  it('accepts a completed upload when only its final response was lost', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json({ ...file, version: '1' }))
      .mockResolvedValueOnce(init())
      .mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValueOnce(json(file));
    vi.stubGlobal('fetch', fetcher);
    expect(await client().save(scene(), binding, signal(), () => {})).toEqual(file);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it('rejects an upload session on another origin before sending it credentials', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json({ ...file, version: '1' }))
      .mockResolvedValueOnce(
        new Response(null, { headers: { Location: 'https://example.com/upload' } }),
      );
    vi.stubGlobal('fetch', fetcher);
    await expect(client().save(scene(), binding, signal(), () => {})).rejects.toThrow(
      'valid upload session',
    );
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('retries when the upload response body is interrupted after its headers arrive', async () => {
    const brokenBody = new ReadableStream({
      start(controller) {
        controller.error(new TypeError('connection closed'));
      },
    });
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(json({ ...file, version: '1' }))
        .mockResolvedValueOnce(init())
        .mockResolvedValueOnce(new Response(brokenBody)),
    );
    await expect(client().save(scene(), binding, signal(), () => {})).rejects.toMatchObject({
      kind: 'retryable',
    });
  });

  it.each([
    [401, 'auth'],
    [429, 'retryable'],
    [503, 'retryable'],
    [403, 'error'],
  ] as const)('classifies HTTP %i without claiming a save', async (status, kind) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({}, status)));
    await expect(client().save(scene(), binding, signal(), () => {})).rejects.toMatchObject({
      kind,
    });
  });

  it('keeps authorization failures distinct from network errors', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const unauthorized = new GoogleDriveClient(() => {
      throw new DriveError('Reconnect', 'auth');
    });
    await expect(unauthorized.allocateId()).rejects.toMatchObject({ kind: 'auth' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('lists only app-created scenes and carries the next page token', async () => {
    const fetcher = vi.fn().mockResolvedValue(json({ files: [file], nextPageToken: 'next' }));
    vi.stubGlobal('fetch', fetcher);
    expect(await client().list('previous')).toEqual({ files: [file], nextPageToken: 'next' });
    const query = new URL(fetcher.mock.calls[0][0]).searchParams;
    expect(query.get('q')).toContain("key='kitbasher' and value='scene'");
    expect(query.get('pageToken')).toBe('previous');
  });

  it('validates recovery bindings and strips any unrelated data', () => {
    expect(readDriveBinding({ ...binding, accessToken: 'must-not-persist' })).toEqual(binding);
    expect(readDriveBinding({ id: '../another', version: '1' })).toBeNull();
    expect(readDriveBinding({ id: 'valid', version: 1 })).toBeNull();
  });
});
