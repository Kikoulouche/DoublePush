# Forgejo, GitHub and other servers

[Français](../fr/services.md)

An account needs an **access token**: a password only for DoublePush, that you can delete at any time. Enter it in the application, and nowhere else.

## Forgejo and Gitea

1. In _Settings_, _Accounts_, _Connect an account_, choose _Forgejo or Gitea_, and type the address of the site.
2. _Create a token on the site_ opens the right page: your settings, _Applications_.
3. Give the token a name, access to all your repositories, and these permissions:
   - **repository**: read and write, to send and to create versions
   - **user**: read and write, to know who you are and to create a repository
4. Copy the token into DoublePush. The site only shows it once.

**HTTPS is needed.** Plain HTTP is only accepted for a server on your local network or a VPN, once you agreed: anyone on the way could read your files and your token.

**An internal certificate** is not a problem: choose the certificate of your authority. It is added to those your system knows, and the verification stays on.

## GitHub

1. Choose _GitHub_, then _Create a token on the site_. The right scopes are already selected:
   - **repo**: to send, and to create repositories and versions
   - **workflow**: to send the files of `.github/workflows`
2. Choose an expiry date, create the token, and copy it into DoublePush.

This is a “classic” token. It opens all your repositories: this is why DoublePush only keeps it encrypted, and never gives it to another server.

GitHub can hide your e-mail address: in its settings, _Emails_, take the `noreply` address, then use it in _Settings_, _Sending_, _Author of the versions_.

## Another Git server

Choose _Another Git server, by its address_ when you add the project. HTTPS and SSH work, with what Git already knows: your SSH keys, or its own credential helper.

DoublePush cannot ask such a server whether a repository is private. **You must confirm it for each project.** If anyone can read it without a password, the send is refused all the same.

## When a repository changes

If the private repository becomes public, or if its state cannot be read, **nothing private is sent**. The public side goes on.
