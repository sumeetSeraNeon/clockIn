import {
  deriveEntryStatus,
  derivePeriodStatus,
  deriveSliceStatus,
  isLineEditable,
} from './timesheet-status';

describe('deriveSliceStatus', () => {
  it('is null with no lines', () => {
    expect(deriveSliceStatus([])).toBeNull();
  });

  it('is null when only draft lines remain', () => {
    expect(deriveSliceStatus(['draft', 'draft'])).toBeNull();
  });

  it('ignores draft lines added after approval', () => {
    expect(deriveSliceStatus(['approved', 'draft'])).toBe('approved');
  });

  it('stays submitted while any line is waiting', () => {
    expect(deriveSliceStatus(['submitted', 'approved'])).toBe('submitted');
    expect(deriveSliceStatus(['submitted', 'rejected'])).toBe('submitted');
    expect(deriveSliceStatus(['submitted', 'draft'])).toBe('submitted');
  });

  it('is approved when every relevant line is approved', () => {
    expect(deriveSliceStatus(['approved', 'approved'])).toBe('approved');
  });

  it('is rejected when nothing waits and any line is rejected', () => {
    expect(deriveSliceStatus(['rejected'])).toBe('rejected');
    expect(deriveSliceStatus(['approved', 'rejected'])).toBe('rejected');
    expect(deriveSliceStatus(['rejected', 'draft'])).toBe('rejected');
  });
});

describe('derivePeriodStatus', () => {
  it('is draft with no live slices', () => {
    expect(derivePeriodStatus([])).toBe('draft');
  });

  it('is approved when all slices are approved', () => {
    expect(derivePeriodStatus(['approved', 'approved'])).toBe('approved');
  });

  it('is rejected when any slice is rejected and none waiting', () => {
    expect(derivePeriodStatus(['approved', 'rejected'])).toBe('rejected');
  });

  it('is submitted while any slice is waiting', () => {
    expect(derivePeriodStatus(['submitted'])).toBe('submitted');
    expect(derivePeriodStatus(['submitted', 'rejected'])).toBe('submitted');
    expect(derivePeriodStatus(['submitted', 'approved'])).toBe('submitted');
  });
});

describe('deriveEntryStatus', () => {
  it('is null with no lines', () => {
    expect(deriveEntryStatus([])).toBeNull();
  });

  it('is approved only when all lines are approved', () => {
    expect(deriveEntryStatus(['approved'])).toBe('approved');
    expect(deriveEntryStatus(['approved', 'draft'])).toBe('draft');
  });

  it('is submitted when any line is submitted', () => {
    expect(deriveEntryStatus(['submitted', 'draft'])).toBe('submitted');
    expect(deriveEntryStatus(['submitted', 'rejected'])).toBe('submitted');
  });

  it('is rejected when any line is rejected and none submitted', () => {
    expect(deriveEntryStatus(['approved', 'rejected'])).toBe('rejected');
    expect(deriveEntryStatus(['rejected', 'draft'])).toBe('rejected');
  });

  it('is draft for draft-only lines', () => {
    expect(deriveEntryStatus(['draft', 'draft'])).toBe('draft');
  });
});

describe('isLineEditable', () => {
  it('allows draft and rejected only', () => {
    expect(isLineEditable('draft')).toBe(true);
    expect(isLineEditable('rejected')).toBe(true);
    expect(isLineEditable('submitted')).toBe(false);
    expect(isLineEditable('approved')).toBe(false);
    expect(isLineEditable('locked')).toBe(false);
  });
});
