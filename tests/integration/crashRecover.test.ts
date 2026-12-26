import { it } from 'vitest';
import { crashRecovering } from '../helpers/crashReceive';

it('leaves a whole project or nothing when a recovery is killed', () => crashRecovering(1, 3));
