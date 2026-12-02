// Standalone mock identity provider for local development and browser tests only.
// Usage: tsx tests/support/run-mock-idp.ts  (env: MOCK_IDP_PORT, MOCK_IDP_TENANT, MOCK_IDP_CLIENT_ID, MOCK_IDP_CLIENT_SECRET)
import { startMockOidc } from './mock-oidc.js';

export const DEMO_USERS = [
  { oid: '00000000-0000-4000-8000-00000000ad01', name: 'Asha Admin', email: 'asha.admin@example.test' },
  { oid: '00000000-0000-4000-8000-00000000a601', name: 'Arjun Agent', email: 'arjun.agent@example.test' },
  { oid: '00000000-0000-4000-8000-00000000a602', name: 'Neha Network', email: 'neha.agent@example.test' },
  { oid: '00000000-0000-4000-8000-00000000ae01', name: 'Meera Manager', email: 'meera.manager@example.test' },
  { oid: '00000000-0000-4000-8000-00000000e001', name: 'Ravi Employee', email: 'ravi.employee@example.test' },
  { oid: '00000000-0000-4000-8000-00000000e002', name: 'Priya Employee', email: 'priya.employee@example.test' },
];

const mock = await startMockOidc({
  port: Number(process.env.MOCK_IDP_PORT ?? 4010),
  host: process.env.MOCK_IDP_HOST ?? '127.0.0.1',
  publicUrl: process.env.MOCK_IDP_PUBLIC_URL,
  tenantId: process.env.MOCK_IDP_TENANT ?? '11111111-2222-3333-4444-555555555555',
  clientId: process.env.MOCK_IDP_CLIENT_ID ?? 'absolute-desk-dev',
  clientSecret: process.env.MOCK_IDP_CLIENT_SECRET ?? 'dev-only-secret',
  users: DEMO_USERS,
});
console.log(`mock identity provider (TEST ONLY) issuer: ${mock.issuer}`);
