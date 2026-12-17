// Skill combos per champion (Data Dragon id -> [name, sequence, tip]).
// Written from community knowledge of each kit; kits change, so keep them short and general.
import af from './a-f';
import gl from './g-l';
import mr from './m-r';
import sz from './s-z';

export const COMBOS: Record<string, [string, string, string][]> = { ...af, ...gl, ...mr, ...sz };
