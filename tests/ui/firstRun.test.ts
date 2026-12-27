import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { launchApp } from '../helpers/app';
import { okGit } from '../helpers/sandbox';

const files = async (folder: string): Promise<string[]> =>
  (await okGit(folder, 'ls-tree', '-r', '--name-only', 'main')).trim().split('\n');

const windows = process.platform === 'win32';

it('leads a new user from the first start to the first send, in French', async () => {
  const test = await launchApp({
    welcomed: false,
    // Windows has its own settings for that, and its keyring is always there.
    ...(windows
      ? { settings: { language: 'fr' } }
      : { env: { LANG: 'fr_FR.UTF-8', LANGUAGE: 'fr' } }),
    // Without a keyring: the tokens stay in memory.
    args: ['--password-store=basic'],
  });
  const { page, home, site, folder } = test;
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.getByRole('heading', { name: 'Langue et apparence' }).waitFor();
  await page.getByLabel('Brume').check();
  expect(await page.locator('html').getAttribute('data-theme')).toBe('brume');
  await button('Continuer').click();
  await page.getByText(/Git \d+\.\d+/).waitFor();
  await button('Continuer').click();

  // A wrong token is explained, and what was typed stays.
  const connect = async (url: string, token: string): Promise<void> => {
    await page.getByLabel('Adresse du site').fill(url);
    await page.getByLabel('J’accepte une connexion non chiffrée').check();
    await page.getByLabel('Jeton d’accès').fill(token);
    await button(windows ? 'Connecter' : 'Connecter pour cette session').click();
  };
  await connect(home.url, 'wrong-token');
  await page.getByText('Le serveur a refusé la connexion.').waitFor();
  expect(await page.getByLabel('Adresse du site').inputValue()).toBe(home.url);
  await connect(home.url, home.token);
  await page.getByRole('status').getByText(home.url).waitFor();
  await button('Continuer').click();
  await button('Plus tard').click();
  await test.chooses(folder.project);
  await button('Ajouter un projet').click();

  await button('Choisir un dossier').click();
  await page.getByLabel('Dépôt', { exact: true }).selectOption({ label: 'me/shop (vide)' });
  await page.getByLabel('Un dépôt de l’un de mes comptes').check();
  await button('Connecter un compte').nth(1).click();
  await page.getByLabel('Forgejo ou Gitea').check();
  await connect(site.url, site.token);
  await page
    .getByLabel('Dépôt', { exact: true })
    .nth(1)
    .selectOption({ label: 'me/shop-public (Public, vide)' });
  await button('Continuer').click();
  await button('Ajouter ce projet').click();

  await page.getByText('2 fichiers retenus côté privé').waitFor();
  // Without a description nothing leaves.
  await button('Tout envoyer').click();
  expect(await page.getByLabel('Décris ce qui a changé').getAttribute('aria-invalid')).toBe('true');
  await page.getByLabel('Décris ce qui a changé').fill('Première version');
  await button('Tout envoyer').click();
  const result = page.getByRole('status', { name: 'Résultat de l’envoi' });
  await result.waitFor();
  expect(await result.getByText('Envoyé.').count()).toBe(2);
  expect(await files(home.folder())).toContain('.env');
  expect(await files(site.folder())).toEqual(['.gitignore', 'src/app.js']);

  // The tokens are nowhere on the disk, nor in the page.
  const base = path.join(folder.directory, 'user');
  for (const entry of await readdir(base, { recursive: true, withFileTypes: true }))
    if (entry.isFile()) {
      const content = await readFile(path.join(entry.parentPath, entry.name)).catch(() => '');
      for (const { token } of [home, site]) expect(content.includes(token), entry.name).toBe(false);
    }
  expect(await page.content()).not.toContain(home.token);

  await test.restart();
  await test.page.getByRole('button', { name: 'Ouvrir my shop' }).waitFor();
  await test.page.getByRole('button', { name: 'Paramètres' }).click();
  await test.page.getByRole('tab', { name: 'Comptes' }).click();
  const again = test.page.getByText('Jeton à saisir à nouveau');
  if (windows) {
    await test.page.getByText(home.url).first().waitFor();
    expect(await again.count()).toBe(0);
  } else await again.first().waitFor();
});

it('explains what to do without Git', async () => {
  const test = await launchApp({ welcomed: false, env: { PATH: '/nonexistent' } });
  const { page } = test;
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Check again' }).click();
  await page.getByRole('alert').first().waitFor();
  // The next step needs it.
  expect(await page.getByRole('button', { name: 'Continue' }).count()).toBe(0);
});
