# jetdb 0.4.0 reference output

The output of jetdb-cli 0.4.0 (https://github.com/dominion525/jetdb, MIT OR
Apache-2.0) for the four forms and reports of `../palm-grove-model-answer.accdb`:
`jetdb form controls <file> <name>` as `<name>--controls.txt` and
`jetdb form props <file> <name>` as `<name>--props.txt`. Made once with the
jetdb CLI built from crates.io (`cargo install jetdb-cli --version 0.4.0`);
`tests/database-assessment/design.check.ts` compares DINO's design reader
(`src/lib/accdb/design/`) with them.

jetdb cannot read the Blob of UNPAID TREATMENTS REPORT as a tree (it has a
node with no property entries, see `src/lib/accdb/design/blob.ts`), so for
that report it gives each control's properties only from its Name on; DINO
reads the whole tree, and the check takes jetdb's lines there as a subset.
