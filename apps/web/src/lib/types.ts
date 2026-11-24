import type { DeliveryStatus, MembershipRole } from "@webhooklab/shared";

export interface User {
  id: string;
  email: string;
  createdAt: string;
}

export interface Workspace {
  id: string;
  name: string;
  createdAt: string;
  role: MembershipRole;
}

export interface MeResponse {
  user: User;
  workspaces: Workspace[];
}

export interface WorkspaceStats {
  incomingEvents: number;
  activeEndpoints: number;
  activeDestinations: number;
  succeededDeliveries: number;
  failedDeliveries: number;
  pendingDeliveries: number;
}

export interface Endpoint {
  id: string;
  workspaceId: string;
  publicId: string;
  name: string;
  active: boolean;
  expiresAt: string | null;
  createdAt: string;
  url: string;
  eventCount?: number;
}

export interface EventSummary {
  id: string;
  endpointId: string;
  endpointName: string;
  method: string;
  contentType: string | null;
  sourceIp: string | null;
  receivedAt: string;
  byteSize: number;
}

export interface EventDetail {
  id: string;
  endpointId: string;
  workspaceId: string;
  method: string;
  headers: Record<string, string | string[]>;
  query: Record<string, unknown>;
  contentType: string | null;
  sourceIp: string | null;
  receivedAt: string;
  body: {
    text: string;
    base64: string;
    byteSize: number;
    isUtf8: boolean;
    json: { valid: true; value: unknown } | { valid: false };
  };
}

export interface Destination {
  id: string;
  workspaceId: string;
  name: string;
  url: string;
  active: boolean;
  createdAt: string;
}

export interface DestinationWithSecret extends Destination {
  /** Plaintext signing secret: only returned on create and rotate. */
  secret: string;
}

export interface DeliveryAttempt {
  id: string;
  deliveryId: string;
  attemptNumber: number;
  startedAt: string;
  completedAt: string | null;
  attemptedAt: string;
  responseStatus: number | null;
  durationMs: number | null;
  errorMessage: string | null;
  responseHeaders: Record<string, string> | null;
  responseBody: string | null;
}

export interface Delivery {
  id: string;
  eventId: string;
  destinationId: string;
  workspaceId: string;
  status: DeliveryStatus;
  attemptCount: number;
  idempotencyKey: string;
  createdAt: string;
  updatedAt: string;
  destination: { id: string; name: string; url: string; active: boolean };
  event: { id: string; endpointId: string; method: string; contentType: string | null; receivedAt: string };
  /** List view: HTTP status of the latest attempt. */
  lastResponseStatus?: number | null;
  /** Detail view: the latest attempt. */
  lastAttempt?: DeliveryAttempt | null;
}

export interface PageMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface Paginated<T> {
  data: T[];
  meta: PageMeta;
}
