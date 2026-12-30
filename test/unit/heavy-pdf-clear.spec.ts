import { describe, expect, it } from 'vitest';

import { DEFAULT_APP_SETTINGS } from '../../src/core/settings/app-settings';
import {
  FREE_MAX_PDF_PAGES,
  freePageLimitMessage,
} from '../../src/modules/banking/services/free-plan-limit';
import {
  validateClearConfirm,
  CLEAR_ORDER,
} from '../../src/modules/organization/services/workspace-clear.service';

describe('heavy PDF early access', () => {
  it('allows 1275-page PDF: limit 2000 everywhere', () => {
    expect(FREE_MAX_PDF_PAGES).toBe(2000);
    expect(DEFAULT_APP_SETTINGS.freeMaxPdfPages).toBe(2000);
    expect(freePageLimitMessage(2500)).toContain('2,000');
  });
});
describe('clear-all confirm', () => {
  it('needs exact name + phrase', () => {
    expect(validateClearConfirm('GM Corp', 'GM Corp', 'CLEAR ALL DATA')).toBeNull();
    expect(validateClearConfirm('GM Corp', 'gm corp', 'CLEAR ALL DATA')).toBeTruthy();
    expect(validateClearConfirm('GM Corp', 'GM Corp', '')).toBeTruthy();
  });
  it('order deletes children before parents, keeps tenant/users/chart', () => {
    expect(CLEAR_ORDER.indexOf('bankTransaction')).toBeLessThan(
      CLEAR_ORDER.indexOf('bankStatement'),
    );
    expect(CLEAR_ORDER).not.toContain('tenant');
    expect(CLEAR_ORDER).not.toContain('chartOfAccount');
  });
});
