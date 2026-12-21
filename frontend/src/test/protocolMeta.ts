import type { ProtocolMeta } from '@/types';
import served from './protocolMeta.json';

// GET /meta/protocols as the api-server serves it, params emptied. The JSON
// is a golden of api-server's TestMetaProtocolsFrontendFixture: a matrix
// change in shared/protocol turns that test red until it is regenerated
// (cd api-server && UPDATE_GOLDEN=1 go test ./internal/handler/).
export const protocolMeta: ProtocolMeta[] = served;
