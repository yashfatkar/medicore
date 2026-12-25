export interface Quality { received: number; used: number; excluded: Record<string, number> }
export interface Summary { count: number; median: number; p90: number; longest: number }
export type Group = Summary & { name: string };
export interface Utilization { doctors: { name: string; availableMinutes: number; usedMinutes: number; noShowMinutes: number; usedPercent: number | null }[]; usedPercent: number | null; noShowPercent: number | null; dataQuality: Quality }
export interface Waits { minutes: Summary | null; groups: Group[]; dataQuality: Quality }
export interface Labs { hours: Summary | null; groups: Group[]; collectionHours: Summary | null; waiting: number; dataQuality: Quality }
export interface Cell { name: string; count: number | null; hidden: boolean }
export interface Population { total: number | null; ages: Cell[]; sexes: Cell[]; smallestGroup: number; dataQuality: Quality }
export interface FileReport { dataQuality: Quality; issues: { row: number; column: string; reason: string }[]; issuesShown: number }

const REASONS: Record<string, string> = {
  time_missing: 'Check-in or visit time is missing', seen_before_check_in: 'Visit starts before check-in', times_out_of_order: 'Times are in the wrong order',
  ends_before_start: 'Ends before it starts', age_not_possible: 'Age is not possible', missing_value: 'Value is missing', not_a_number: 'Not a number', not_a_date: 'Not a date',
  time_zone_missing: 'Time zone is missing', unknown_test: 'Unknown test', unit_not_allowed_for_test: 'Unit does not fit the test', value_not_possible: 'Value is not possible. Check the unit',
  reference_low_above_high: 'Low limit is above the high limit', result_before_order: 'Result is before the order', duplicate: 'The same row appears twice',
  same_id_different_content: 'The same id is used for different rows', wrong_number_of_columns: 'Wrong number of columns', text_too_long: 'Text is too long', unknown_status: 'Unknown status',
};
export const reasonText = (r: string) => REASONS[r] ?? r.replace(/_/g, ' ');
