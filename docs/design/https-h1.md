# HTTPS-1: no warnings, with and without internet

> **Stage 1 approved ("Build stage 1") and built on 2026-12-24**: §7 says what is built and where it differs, §8 what was tried.
> **Stage 2, the internet certificate, is not approved and nothing of it is built.** Asked for by the owner after trying
> [WEB-1 stage B](web-device-w1.md) ("works, although the warnings are annoying. Can we do both versions so if there is no internet - it falls
> back to local certificate?").
> *Inferred* marks what was neither read in the code nor tried.

## 1. The answer

Yes, both can work side by side on the same port. The hub shows each device the certificate of the name it asked for.

What was found on the way changes the order, though:

- **The local certificate gives no warning at all once it is installed on a device.** That is what an iPhone does already. A Mac, a
  Windows computer and an Android phone can do the same, once. Then nothing else is needed, with or without internet.
- **The fallback needs that too.** Without internet the page goes on over the local certificate, and a browser lets it only if
  the certificate is trusted on that device. So installing is not the other way: it is the ground both stand on.
- **The internet certificate is not what fails without internet.** It is good for weeks. What fails is the *name*: nobody is there to
  say where it leads.

| | Local certificate, installed once | A real certificate as well |
|---|---|---|
| Warnings | none on a device that installed it | none anywhere, also for a guest |
| Without internet | works | the page opens from the browser's own copy and goes on over the local one |
| You do | a minute a device, again after two years | a name under fractonica.com, an account at Let's Encrypt, a small DNS service with a key that may change one record |
| With a VPN on the device | works | **does not on the Mac it was tried on**: the VPN answers every name itself and cannot reach the home. It needs an exception in the VPN |
| Others can see | nothing | the name, and the hub's address at home, stand in public lists |

**Recommended: stage 1 now, and stage 2 only if you miss it** (guests, many devices). Stage 1 already does the falling back, so
stage 2 adds one more address to its list and nothing has to be done twice.

## 2. Decisions

**D1. The page finds its own way.** The hub tells the page all its secure addresses, best first: the real name (stage 2), the local name,
the number. The page quietly tries them and takes the first this device trusts. So:
- the plain address and the QR code of PAIR lead **straight to the secure page**, without a button and without a warning, on a device that has the certificate;
- on one that has not, all is as today: the plain page works, and its panel shows the way.

**D2. Installing is one page for every kind of device.** CAMERA AND MICROPHONE in the panel shows the steps for what it runs on: iPhone and iPad (as
now), Mac, Windows, Android. Going on past the warning stays possible, below it.
On the hub's own Mac `fr records cert --trust` does it in one command. macOS asks for your password: the hub never does it by itself.

**D3. The page stays in the browser.** The browser keeps a copy, so the page opens when its address leads nowhere: no internet, or the hub
has another number today. When one address stops answering, the page goes on over the next by itself, as the same device,
with its camera. It keeps only the page: nothing of the hub, no answer, no picture. A new build replaces it at the next visit.

**D4. The real certificate (stage 2).** The hub gets it itself from Let's Encrypt for one name, `<something>.fractonica.com`, and renews it when a third of its time is
left. Today that is 90 days; [64 from February 2027, 45 from February 2028](https://letsencrypt.org/2026/10/07/64-day-certs). So an outage of two weeks does no harm.
When it cannot renew, it says so in `fr hub status`, and the local certificate goes on.
- To prove that the name is yours, a DNS record must change each time. **The hub must not hold the key to your whole domain.** So that one
  record is pointed, once, at a small DNS service whose key can change nothing else.
- Let's Encrypt planned a way without such changes (`dns-persist-01`): one record, once, no key at all. In July 2026 it was
  [not switched on yet](https://community.letsencrypt.org/t/dns-persist-01-deployment-status-and-timeline/246468). If it is by then, it replaces the DNS service.
- The name should say nothing about the home: every certificate is listed publicly.

**D5. What stays.** Port 7424 plain and 7425 secure, `fr records cert`, the hub's own certificate and those who installed it. Nobody installs anything again.

## 3. Not chosen

- **The name in the router**, so that it works without internet: many routers cannot do it, each is set up in its own way, and a VPN goes past the router.
- **The server of fractonica.com proves the name** (it would need no key anywhere): then the public name has to lead to that server, and only the router could lead it home.
- **A page on fractonica.com that talks to the hub at home**: browsers stop it (WEB-1 §2).

## 4. Stages

| Stage | What | You do |
|---|---|---|
| **1** | D1, D2, D3 | install the certificate on each device you want free of warnings; one hub restart |
| **2** | D4 | choose the name; agree to Let's Encrypt's terms; one account at a DNS service; two DNS records; an exception in the VPN |

**Done when** (stage 1): a Mac, an iPhone and an Android device with the certificate go from the QR code to a live camera without a warning; the internet is
unplugged and all three are loaded anew and work; the hub gets another number and they find it.

## 5. Risks

| Risk | What is done |
|---|---|
| Somebody on the network hands a device another certificate, since it is fetched over plain `http` | the page shows its fingerprint to compare with `fr records cert`; on the hub's own Mac it never crosses the network |
| Installing a certificate sounds dangerous, and usually is | this one is good for this hub's name and number only, and its signing key is gone (tried: macOS refuses it for another site) |
| Android says "your network may be monitored" while it is installed (*inferred*) | the steps say so before |
| A page kept in the browser grows old | the hub is asked first, the copy is used only when it does not answer |
| The hub's number changes: the certificate names the old one | devices come by the local name; `--renew` would make everybody install again, so it is not done by itself |

## 6. What was tried before building (2026-12-24)

| | |
|---|---|
| macOS judging the lab hub's certificate as if it were installed (nothing was installed) | accepted for its name and its number, refused for `example.com` |
| Two certificates on one port, each for its name, in Chrome | works |
| The real name gone, the page loaded anew, the local certificate trusted | the page opens at its old address, still paired, and reaches the hub in 16 ms; the (made-up) camera works |
| The same, the local certificate not trusted | the page opens, the hub is out of reach |
| A public name that leads to the hub, on a Mac with a VPN | no connection |

These were scratch programs on private servers; nothing of them is in the repository. **Not tried:** installing it on a Mac, Windows or Android; Safari and
Firefox keeping the page; whether the home router lets a public name lead to a home address (some refuse it).

## 7. As built: stage 1 (2026-12-24)

How to use it: [the manual](../user-manual.md#a-browser-as-a-device). How it works: [spec 13 §13.12](../spec/13-clients.md).

| Part | Where |
|---|---|
| A device with several addresses of its hub (`hub` as a function, `node.hub`) | `packages/node/src/node.ts` |
| D1: which secure address this device trusts, and the way there | `packages/device-page/src/way.ts`, `main.ts` (`begin`, `goOn`) |
| D2: the steps for each kind of device; NO MORE WARNINGS | `packages/device-page/src/install.ts`, `main.ts` (`openSecure`, `openTrust`) |
| D2: `fr records cert --trust` | `packages/cli/src/trust.ts` |
| D3: the page kept in the browser | `packages/device-page/src/sw.ts`, written with its list of files by `vite.config.ts` |
| The hub: `fingerprint` in `GET /v1`, its own https addresses in the page's content policy, `/device/sw.js` | `packages/hub/src/records/{index,page}.ts` |

No operation changed, so the registry's hash is the same: the app and the boards notice nothing.

**Different from the plan, or decided on the way**

- **`#plain`.** A secure page can show no plain `http` address, and D1 sends every trusted device to the secure one. So a tablet that is there to
  show such addresses can be told to stay: `http://<hub>:7424/device#plain`, once.
- **NO MORE WARNINGS** is new: a browser that was let past its warning keeps no page, and that is how the page knows. It then offers the
  steps in its panel, where somebody who is annoyed by the warning looks.
- **`--trust` compares first.** It takes the certificate from the hub's https port and installs it only if it is the one the hub says it
  has. It trusts it for this user and for web pages, not for the whole Mac.
- The page waits at most 1.5 s for an address it trusts, and at most 3 s for the hub before it opens the kept copy.
- A kept copy that the hub refuses (too old, or removed by its owner) goes on to the address that answers.

## 8. What was tried: stage 1

In headless Chrome on private hubs, with Chrome's made-up camera (`tools/device-trust-check.ts`, 12 checks; `device-secure-check.ts`, 16;
`device-page-check.ts`, 26):

| | |
|---|---|
| From the QR code's link to a paired device on the secure page, no warning, no button | 0.2 s |
| A device paired at the plain address before the certificate was trusted | goes to the secure page at its next visit, the same device |
| Its name gone | the page opens, is online over the other address in 0.3 s, takes a photo, shows a picture |
| The hub off | the page opens and says so; online 3 to 4 s after the hub's start |
| Another build of the page | taken at the next visit; with the hub off the newest one opens; one older copy is kept, no more |
| Not trusted | all as before; steps for five kinds of system, each inside a phone's width |

**"Trusted" was a switch of that Chrome**, which stands for an installed certificate. `fr records cert --trust` was tried against a stand-in for
macOS's `security`; the real one was not run, since installing a certificate is the owner's act.

**Not tried:** a real installation on a Mac, Windows, Android or an iPhone, and whether the steps' words match what those systems say today;
Safari and Firefox keeping the page; a real phone on real Wi-Fi; pulling the internet's plug (nothing here asks the internet for anything).
