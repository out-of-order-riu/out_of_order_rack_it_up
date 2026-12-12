export type GuidedPresetId = 'orders-baseline' | 'orders-recovery' | 'accessibility';

export type GuidedPreset = {
  id: GuidedPresetId;
  label: string;
  route: string;
  behavior: string;
  expected: string;
};

/**
 * Only the workflow files already shipped with the local guided CLI are offered.
 * The bridge maps these IDs to fixed files and flags; the browser never supplies either.
 */
export const guidedPresets: readonly GuidedPreset[] = [
  {
    id: 'orders-baseline',
    label: 'Orders baseline',
    route: '/orders',
    behavior: 'Read-only baseline',
    expected: 'Selects Load orders three times. Each replay must complete GET /api/orders/history and show "No orders yet." No fault is injected.',
  },
  {
    id: 'orders-recovery',
    label: 'Orders failure recovery',
    route: '/orders',
    behavior: 'GET abort evaluation',
    expected: 'Repeats the /orders baseline, then aborts the final order-history GET. The report shows whether the page recovered, stayed loading, or the check was inconclusive.',
  },
  {
    id: 'accessibility',
    label: 'Accessibility only',
    route: 'any page',
    behavior: 'axe-core page check',
    expected: 'Loads the page once, read-only, and checks six axe-core rules. It needs no workflow and runs even when a guided baseline cannot. Results are reported separately from async reliability findings.',
  },
];

export function guidedPreset(id: GuidedPresetId) {
  return guidedPresets.find(preset => preset.id === id) ?? guidedPresets[0];
}
