import { DoublePushError } from '../../../core/errors';
import { RELEASES_PAGE } from '../../../services/updates';
import type { Handlers, Host } from './host';

type UpdateMethod = Extract<keyof Handlers, `updates.${string}`>;

/** New versions of DoublePush itself. */
export const updateHandlers = (host: Host): Pick<Handlers, UpdateMethod> => ({
  'updates.state': () => host.updater.view(),
  'updates.check': () => host.updater.check(true),
  'updates.download': () => host.updater.download(),
  'updates.cancel': () => host.updater.cancel(),
  'updates.ignore': ({ ignored }) => host.updater.ignore(ignored),
  'updates.restart': () => {
    // Nothing is ever installed in the middle of an operation.
    if (host.isBusy()) throw new DoublePushError('locked', 'An operation is in progress.');
    if (!host.updater.isReady) throw new DoublePushError('invalid-input', 'Nothing to install.');
    host.desktop.restart();
    return Promise.resolve(null);
  },
  'updates.page': async () => {
    const { found } = await host.updater.view();
    await host.desktop.openLink(found ? `${RELEASES_PAGE}/tag/v${found.version}` : RELEASES_PAGE);
    return null;
  },
});
