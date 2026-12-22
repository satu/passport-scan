# passport-scan

You need passport details from your friends, say to book flights or check everyone in, and you'd
rather they didn't send photos of their passports over chat. This is a one-off page for that. They open a link, point the camera at their passport, check what was read, and press Send. You see the details on
your own page, with a copy button for every field.

## Start it

With Docker, from this folder:

    docker build -t passport-scan . && docker run --rm -it --init --name passport-scan passport-scan

Or without Docker, with Node 20+ and `cloudflared` installed:

    node server.mjs

It opens a temporary Cloudflare tunnel (no account or domain needed) and prints two links. Cloudflare
sometimes takes a while to publish the address ([known issue](https://github.com/cloudflare/cloudflared/issues/1835)),
so the links can take 20 minutes or more to appear. Leave it running. Open the first one yourself. It has a Share button that sends your friends the second.

Try it with your own passport before you send it out.

To leave it running after you close the terminal, use `-d` in place of `-it` and read the links with
`docker logs passport-scan`.

## Stop it

Press "Delete everything and switch off" on your page. That wipes the details, closes the tunnel and
ends the program. Ctrl+C does the same, and it switches itself off after 48 hours. Restarting makes
new links, so the old ones stop working.

## Settings

| Variable   | Default | What it does                                              |
|------------|---------|-----------------------------------------------------------|
| `NAME`     | your friend | The name your friends see                             |
| `HOURS`    | 48      | Switches itself off after this long                       |
| `TUNNEL=0` |         | No tunnel, links on localhost only, for trying changes    |

With Docker, pass them as `-e NAME=Sam -e HOURS=12`.

## Where the details go

- The picture is read on your friend's phone and never uploaded. Nothing loads from other sites.
- The details are encrypted on their phone with a key that sits after the # in the links. Browsers
  never send that part, so what passes through Cloudflare is unreadable without the link.
- This program keeps them in memory only. Nothing is written to disk or to the log.
- The friends' link can only send. Reading needs your link, so keep that one to yourself.

## What it doesn't protect against

- Anyone who has your results link can read everything. The links are also in the terminal or
  `docker logs`, so don't run this on a machine you share.
- Both links hold the same key. Someone with the friends' link still can't fetch the details, but
  send it privately and not in a public place.
- The pages themselves come through Cloudflare's tunnel. You're trusting Cloudflare not to tamper
  with them, because altered pages could leak the key.
- Your friends can't tell your link from a stranger's. Tell them it's coming, and set `NAME`.

This is a small tool for people who know each other, and it hasn't had a security audit.

## How the reading works

`imaging.js` finds the two lines at the bottom of the photo page, straightens them and evens out the
light. Tesseract, with a model trained on passport lines, reads the letters. `mrz.js` turns them into
fields and verifies the number and both dates against the check digits printed in the passport. Two
camera frames have to agree. Names have no check digit, and a few letter pairs (G and Q, for example)
get past the check digits, so the page shows a close-up for your friend to compare.

`node --test` runs the tests for that part.

## Licence

BSD 3-Clause, see [LICENSE](LICENSE). The files in `public/vendor` have their own licences, listed in
[LICENSES.txt](public/vendor/LICENSES.txt).
