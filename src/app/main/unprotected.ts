import { app, dialog } from 'electron';
import { translate } from '../../i18n';

/** Without its sandbox, the window is not opened at all: it is told why, and what to do. */
export async function refuseToStart(): Promise<void> {
  const isFrench = app.getPreferredSystemLanguages()[0]?.toLowerCase().startsWith('fr') ?? false;
  const language = isFrench ? 'fr' : 'en';
  const text = `${translate(language, 'sandbox.title')}\n${translate(language, 'sandbox.text')}`;
  process.stderr.write(`${text}\n`);
  await dialog.showMessageBox({
    type: 'error',
    title: 'DoublePush',
    message: translate(language, 'sandbox.title'),
    detail: translate(language, 'sandbox.text'),
  });
  app.exit(1);
}
