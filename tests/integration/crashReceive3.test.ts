import { it } from 'vitest';
import { crashReceiving } from '../helpers/crashReceive';

// Split in files that run at the same time.
it('loses nothing when a reception is killed, from action 7', () => crashReceiving(7, 12));
