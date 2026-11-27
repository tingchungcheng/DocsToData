# Test data

Fake PDFs for trying DocsToData without real company documents. Everything in
them is invented: the company (Lumenfield Systems), its clients, vendors,
people, prices and dates. Each page footer says so.

| Project | Request | SR1 (UI design) | SR3 (test cases) | Sign-off | Quotations |
| --- | --- | --- | --- | --- | --- |
| Nimbus Customer Portal | ✓ | ✓ | ✓ | ✓ | |
| Harbor Inventory Tracker | ✓ | ✓ | | | Brightline Digital, Copperleaf Solutions |
| Kestrel Field Service App | ✓ | | | | |

Upload the files in `pdfs/` from the chat. They are renamed to
`YYYY-MM-DD_Type_Subject-vN` (Request, SR1, SR3, SignOff, Quotation), and the
Projects board then shows Nimbus under Sign off, Harbor under Software review 1
and Kestrel under Project request.

Things to try:

- `#plan` with the Kestrel request form selected: summary, next steps and an
  updated card on the Projects board.
- `#compare` with the two Harbor quotations selected: pros, cons and price.
- `#summarize` on the Nimbus SR3 test cases.

To regenerate the PDFs (needs `pip install reportlab`):

```bash
python test-data/make_test_data.py
```
