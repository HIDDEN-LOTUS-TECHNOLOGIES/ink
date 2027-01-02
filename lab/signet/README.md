# Signet inscribe lab

This page builds and broadcasts a Bitcoin inscription without an ord node. It is hard-coded to **signet**. Signet coins have no value. Mainnet addresses (`bc1`, `1`, `3`), mainnet wallet networks, and any non-signet endpoint are refused.

The page is not linked from the INK home page.

The file picker accepts text, HTML, CSS, SVG, PNG, JPEG, GIF, WebP, JSON, PDF, audio (MP3, WAV, OGG), and video (MP4, WebM). Bodies have to fit in a reveal under Bitcoin Core's 400,000 weight-unit standardness cap. A warning appears above 390,000. ord refuses a heavier reveal unless --no-limit is used. Typed text and `.txt` files are inscribed as `text/plain;charset=utf-8`. When a browser leaves the file type empty, the extension is used; an unknown extension becomes `application/octet-stream`.

Optional Tag 5 metadata can be pasted as JSON or CBOR hex, or loaded from a JSON file. JSON is encoded with the kit CBOR encoder: map key order is preserved, integers stay integers, and a float is used only when the JSON number has a fraction. The page shows the CBOR hex, byte length, 520-byte chunk count, and a decoded preview, and warns on CBOR tags, indefinite lengths, and floats. Empty metadata means the inscription carries no Tag 5 field. The page does not invent a `name` or `attributes` wrapper.

Optional Tag 11 takes a delegate inscription id. When it is set, the envelope includes Tag 11 with the serialized id (32-byte txid in little-endian order, then the index as little-endian with trailing zero bytes trimmed) and the body may be empty. The pre-sign review shows the delegate id. Leave the field blank for the previous envelope bytes.

## Build `app.js`

From the repository root:

```
cd lab/signet
npm ci
npx --yes esbuild@0.28.2 src/ui.js --bundle --format=esm --outfile=app.js --legal-comments=inline --banner:js="/* Signet only. Bundled micro-ordinals@0.4.0, @scure/btc-signer@2.2.0 (paulmillr), and @sats-connect/core@0.19.0. */"
```

The same command is `npm run build` in `lab/signet`. Commit the rebuilt `app.js`. Versions stay pinned in `package.json` and `package-lock.json`.

## What runs where

Everything except the public API calls and the wallet prompt runs in the browser. The libraries are pinned copies of [micro-ordinals](https://github.com/paulmillr/micro-ordinals) 0.4.0, [@scure/btc-signer](https://github.com/paulmillr/scure-btc-signer) 2.2.0 (Paul Miller), and [@sats-connect/core](https://www.npmjs.com/package/@sats-connect/core) 0.19.0, bundled into `app.js`. JSON encoding uses `kit/cbor.js`. Tag 5 validation uses `kit/tag5Validator.js`.

No ord node is contacted. There is no Bitcoin Core and no electrum server.

| Step | Who does it |
|---|---|
| Signet throwaway key, WIF, funding address | Browser, `@scure/btc-signer`. The throwaway key stays in localStorage. |
| Inscription envelope, Tag 5 metadata, Tag 11 delegate, and taproot commit address | Browser, `micro-ordinals` `p2tr_ord_reveal` |
| Unsigned commit review | Browser, decoded inputs, outputs, amounts, and fee |
| Commit and reveal transactions | Browser, `@scure/btc-signer` |
| Throwaway-key signatures | Browser, `@scure/btc-signer`, after the review step |
| Wallet commit signature | Xverse, UniSat, or Fordefi through `@sats-connect/core`, after "Continue to wallet". The page finalizes. |
| Fee suggestion | `GET https://mempool.space/signet/api/v1/fees/recommended` |
| Funding UTXOs | `GET https://mempool.space/signet/api/address/<address>/utxo` |
| Broadcast | `POST https://mempool.space/signet/api/tx` with the raw hex |
| Confirmation | `GET https://mempool.space/signet/api/tx/<txid>/status` |

The commit transaction pays the taproot commit address. The page first shows a decoded unsigned commit: each input (txid, vout, amount, address), each output, the fee and fee rate, the reveal plan, and the Tag 11 delegate when one is set. With a throwaway key, the page signs that commit itself after review. With a wallet, the page builds an unsigned PSBT from the payment address, skips outputs whose creating transaction reveals an inscription on vout 0, asks the wallet to sign without broadcasting, then finalizes and checks the amount, script, and fee. The signed commit and reveal are shown again before broadcast is enabled. The page never asks a wallet to broadcast. The reveal transaction spends that output on the script path and sends 10,000 sats to the destination, ord's default postage. Bitcoin Core's dust minimum for a taproot output is 330 sats. P2WPKH change is 294 sats. For a connected wallet the destination defaults to the ordinals address. The inscription id is `<reveal txid>i0`.

The reveal private key stays in memory. It is not written to localStorage, sessionStorage, IndexedDB, URLs, or logs. Download recovery file is optional. The file contains the reveal private key. Anyone with it can spend the commit output. The recovery JSON holds the reveal key (WIF and hex), the reveal script, the commit address, optional Tag 5 metadata hex, optional Tag 11 delegate id, and `network: "signet"`. The throwaway path also stores that funding key, labeled as the signet throwaway key. The wallet path does not. Recover stuck reveal loads that file, including an older file with no metadata, reads the commit address UTXO from mempool.space, and rebuilds or rebroadcasts only the reveal. If a commit is broadcast and its reveal is not, the page warns before you leave.

Wallet support is listed in [WALLETS.md](./WALLETS.md).

## Faucets

The funding address is a signet `tb1q…` address. Fund it from [signetfaucet.com](https://signetfaucet.com/) or [alt.signetfaucet.com](https://alt.signetfaucet.com/). Then return to this page.

Faucets are run by third parties and are sometimes down. If one fails, try the other or come back later.
