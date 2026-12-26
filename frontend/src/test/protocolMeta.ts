import type { ProtocolMeta } from '@/types';
import served from './protocolMeta.json';

// GET /meta/protocols as the api-server serves it, params and settings emptied. The JSON
// is a golden of api-server's TestMetaProtocolsFrontendFixture: a matrix
// change in shared/protocol turns that test red until it is regenerated
// (cd api-server && UPDATE_GOLDEN=1 go test ./internal/handler/).
export const protocolMeta: ProtocolMeta[] = served;

/** One served entry, for tests that only swap its params. */
export function servedProtocol(name: string): ProtocolMeta {
  const entry = protocolMeta.find((p) => p.name === name);
  if (!entry) throw new Error(`/meta/protocols serves no ${name}`);
  return entry;
}
