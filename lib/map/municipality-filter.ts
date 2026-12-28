const UNASSIGNED_CODE_PATTERN = /^.{2}000$/;
const UNASSIGNED_NAME_MARKER = '所属未定地';

/**
 * Returns true for N03 GIS boundary placeholders ("所属未定地" or prefecture-aggregate XX000 codes)
 * that are not real municipalities and must be excluded from seeds and Mode D map layers.
 */
export function isUnassignedMunicipality(
  code: string | null | undefined,
  name?: string | null,
): boolean {
  if (typeof code === 'string' && UNASSIGNED_CODE_PATTERN.test(code)) {
    return true;
  }
  if (typeof name === 'string' && name.includes(UNASSIGNED_NAME_MARKER)) {
    return true;
  }
  return false;
}
