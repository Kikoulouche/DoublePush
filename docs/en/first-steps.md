# First steps

[Français](../fr/premiers-pas.md)

## 1. Connect your accounts

At the first start, DoublePush asks for your private server, then for your public one. You can also do it later in _Settings_, _Accounts_. [Where to find the tokens](services.md).

## 2. Add a project

Choose _Add a project_, then its folder. DoublePush reads it, changes nothing, and tells what it found:

- **New project**: no Git history yet. Both repositories are created.
- **Clean history**: your repository holds nothing private. It is kept as it is, for the public side.
- **Private files in the history**: your repository becomes the private one, after a copy, and a clean public one is prepared.

Then say where each side goes, read what will be done, and agree. Nothing is sent yet. If a step fails, the folder is put back as it was.

> If private items were **already public**, change the keys concerned. Deleting the files is not enough: others may have them.

## 3. Send

The _Changes_ tab shows the two lists: what the private repository receives, and what the public one receives. Write what changed, then choose _Send everything_.

The message goes to both sides, so **the public can read it**.

If one server is down, the other still receives its part. _Retry the failed send_ finishes later.

## When the public side is blocked

DoublePush shows the file, the line and the reason, never the value. The private side goes on. You can:

- **Add to .gitignore**: the file stays private.
- **Stop tracking publicly**: Git followed it by mistake. The file stays on your computer and on the private side.
- **False alarm**: only for this content, at this place.

If the secret is in a commit that is not online yet, removing it from the file is not enough: it is still in the history. Change the key, then remove that commit with your usual Git tool.

## On another computer

Connect the private account, then choose _Get a project back_. The whole project arrives, `.env` included.

Afterwards, _Get the latest changes_ brings what was done elsewhere. When a file changed on both sides, you choose, and a `.env` is compared key by key. Nothing moves in your folder before you have decided.

## Where things are

Your folder keeps its `.git`: it is the **public** side, and your usual tools work with it. The **private** repository is in the DoublePush folder, away from the project, so that no other program can send it by mistake.
