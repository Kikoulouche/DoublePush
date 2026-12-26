import { it } from 'vitest';
import { crashSending } from '../helpers/crashSend';

// Split in three files that run at the same time: 3 of 3.
it('loses nothing when a send is killed, from action 7', () => crashSending(7));
