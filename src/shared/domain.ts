// Domain vocabulary shared by the API and the web client.
// Business rules that must be enforced live on the server; the client uses these only for display.

export const ROLES = ['employee', 'manager', 'agent', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export const TICKET_TYPES = ['incident', 'service_request', 'access_request', 'asset_request'] as const;
export type TicketType = (typeof TICKET_TYPES)[number];

export const TICKET_STATUSES = [
  'pending_approval',
  'open',
  'assigned',
  'in_progress',
  'on_hold',
  'awaiting_employee',
  'resolved',
  'closed',
  'reopened',
  'rejected',
  'cancelled',
] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const TERMINAL_STATUSES: readonly TicketStatus[] = ['closed', 'rejected', 'cancelled'];

export const IMPACTS = ['individual', 'team', 'organization'] as const;
export type Impact = (typeof IMPACTS)[number];
export const URGENCIES = ['low', 'medium', 'high'] as const;
export type Urgency = (typeof URGENCIES)[number];
export const PRIORITIES = ['P1', 'P2', 'P3', 'P4'] as const;
export type Priority = (typeof PRIORITIES)[number];

export const APPROVAL_STATES = ['not_required', 'pending', 'approved', 'rejected'] as const;
export type ApprovalState = (typeof APPROVAL_STATES)[number];

export type PriorityMatrix = Record<Impact, Record<Urgency, Priority>>;

export const DEFAULT_PRIORITY_MATRIX: PriorityMatrix = {
  individual: { low: 'P4', medium: 'P3', high: 'P2' },
  team: { low: 'P3', medium: 'P2', high: 'P1' },
  organization: { low: 'P2', medium: 'P1', high: 'P1' },
};

export const STATUS_LABELS: Record<TicketStatus, string> = {
  pending_approval: 'Pending approval',
  open: 'Open',
  assigned: 'Assigned',
  in_progress: 'In progress',
  on_hold: 'On hold',
  awaiting_employee: 'Awaiting employee',
  resolved: 'Resolved',
  closed: 'Closed',
  reopened: 'Reopened',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
};

export const TYPE_LABELS: Record<TicketType, string> = {
  incident: 'Incident',
  service_request: 'Service request',
  access_request: 'Access request',
  asset_request: 'Asset request',
};

export const PRIORITY_LABELS: Record<Priority, string> = {
  P1: 'P1 Critical',
  P2: 'P2 High',
  P3: 'P3 Medium',
  P4: 'P4 Low',
};

export const IMPACT_LABELS: Record<Impact, string> = {
  individual: 'Individual',
  team: 'Team',
  organization: 'Organization',
};

export const URGENCY_LABELS: Record<Urgency, string> = { low: 'Low', medium: 'Medium', high: 'High' };

/** Actions that move a ticket between statuses. Server-side workflow validates actor and state. */
export const TICKET_ACTIONS = [
  'start',
  'hold',
  'await_employee',
  'resume',
  'resolve',
  'accept',
  'reopen',
  'cancel',
] as const;
export type TicketAction = (typeof TICKET_ACTIONS)[number];

export interface Problem {
  type: string;
  title: string;
  status: number;
  detail?: string;
  code?: string;
  errors?: Record<string, string>;
  correlationId?: string;
}

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}
