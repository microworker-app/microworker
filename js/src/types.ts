// The API's own types are generated from its OpenAPI document (generated.ts — Task, TaskCreate, Submission, Error …,
// re-exported here). Below: the few the document does not name, used by the hand-written helpers in client.ts.
export type * from './generated.js';
import type { RawResponse } from './generated.js';

/** A file for uploadTaskMedia(). */
export interface MediaFile {
  data: Uint8Array | ArrayBuffer | Blob;
  filename: string;
  /** e.g. image/png; read from a Blob when it has one. */
  contentType?: string;
}

/** A downloaded proof screenshot (getProofFile). */
export type ProofFile = RawResponse;

/** listTasks' query. */
export interface ListTasksParams {
  status?: 'draft' | 'open' | 'paused' | 'completed' | 'cancelled' | 'expired';
  page?: number;
  pageSize?: number;
}

/** What PATCH /tasks/{id} answers (pause, resume, cancel, a draft's fields). */
export interface UpdateTaskResult {
  ok?: boolean;
  status?: string;
  refunded_minor?: number;
  [key: string]: unknown;
}
