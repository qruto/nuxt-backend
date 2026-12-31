/** Whether the app sells something: `billing` is on in backend/backend.ts, so there are prices to show. */
export const useSells = () => useRuntimeConfig().public.backend.capabilities.billing
