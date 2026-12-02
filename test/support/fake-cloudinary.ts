import { Writable } from 'node:stream';
import type {
  CloudinarySdk,
  FetchResource,
} from '../../src/modules/storage/cloudinary-storage.provider';

const FAKE_URL_PREFIX = 'https://res.cloudinary.test/raw/upload/';

type UploadOptions = { public_id: string };
type UploadCallback = (error?: unknown, result?: unknown) => void;

// SDK e rede em memória, com o mesmo comportamento observável do Cloudinary
// para os casos que o provider usa (inclusive 404 e 'not found').
export function createFakeCloudinary() {
  const objects = new Map<string, Buffer>();

  const uploadStream = jest.fn(
    (options: UploadOptions, callback: UploadCallback) => {
      const chunks: Buffer[] = [];
      return new Writable({
        write(chunk: Buffer, _encoding, done) {
          chunks.push(chunk);
          done();
        },
        final(done) {
          objects.set(options.public_id, Buffer.concat(chunks));
          callback(undefined, { public_id: options.public_id });
          done();
        },
      });
    },
  );

  const destroy = jest.fn((publicId: string) => {
    const existed = objects.delete(publicId);
    return Promise.resolve({ result: existed ? 'ok' : 'not found' });
  });

  const url = jest.fn((publicId: string) => `${FAKE_URL_PREFIX}${publicId}`);

  const fetchResource = jest.fn((resourceUrl: string) => {
    const content = objects.get(resourceUrl.slice(FAKE_URL_PREFIX.length));
    return Promise.resolve(
      content
        ? new Response(new Uint8Array(content), { status: 200 })
        : new Response(null, { status: 404 }),
    );
  });

  const sdk = {
    url,
    uploader: { upload_stream: uploadStream, destroy },
  } as unknown as CloudinarySdk;

  return {
    sdk,
    fetchResource: fetchResource as unknown as FetchResource,
    mocks: { uploadStream, destroy, url, fetchResource },
    objects,
  };
}
