// Sample `ord wallet batch` files for the validator page.
// Schema: docs.ordinals.com/guides/batch-inscribing.html

export const SAMPLE_SEPARATE_OUTPUTS = `# valid separate-outputs batch
mode: separate-outputs
postage: 10000
reinscribe: false
inscriptions:
- file: mango.avif
  destination: bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4
- file: tulip.png
  destination: bc1pdqrcrxa8vx6gy75mfdfj84puhxffh4fq46h3gkp6jxdd0vjcsdyspfxcv6
`;

export const SAMPLE_PARENT_METADATA = `# valid batch with a parent and Tag 5 metadata
mode: separate-outputs
parents:
- 6ac5cacb768794f4fd7a78bf00f2074891fce68bd65c4ff36e77177237aacacai0
postage: 12345
inscriptions:
- file: mango.avif
  destination: bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4
  metadata:
    title: Delicious Mangos
    description: >
      Parent batch with CBOR metadata.
      Folded lines stay in this browser.
- file: token.json
  metaprotocol: DOPEPROTOCOL-42069
  metadata:
    author: Satoshi Nakamoto
`;

export const SAMPLE_ERRORS = `# deliberate errors
mode: separate-outputs
postage: 10000
unknown_root: true
parents:
- not-an-inscription-id
inscriptions:
- file: ok.png
  destination: bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4
- destination: tb1qnotavalidaddress
  delegate: also-bad
  mystery: 1
- file: mixed.png
  destination: tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx
`;

export const SAMPLES = {
  separate: SAMPLE_SEPARATE_OUTPUTS,
  parent: SAMPLE_PARENT_METADATA,
  errors: SAMPLE_ERRORS,
};
