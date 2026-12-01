"""Which reader a page is assigned to, without calling Tesseract."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

import fitz

from rag.pdf_parser import extract_pdf_pages_with_reader, reader_for_indexed_pages


class PdfReaderTest(unittest.TestCase):
    def test_a_text_page_is_pymupdf(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "letter.pdf"
            doc = fitz.open()
            page = doc.new_page()
            page.insert_text((72, 72), "This page has a real text layer and does not need OCR.")
            doc.save(path)
            doc.close()

            pages, summary = extract_pdf_pages_with_reader(str(path))
            self.assertEqual(len(pages), 1)
            self.assertEqual(summary["reader"], "pymupdf")
            self.assertEqual(summary["text_pages"], 1)
            self.assertEqual(summary["ocr_pages"], 0)

    def test_an_image_page_already_indexed_counts_as_tesseract(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "scan.pdf"
            doc = fitz.open()
            page = doc.new_page()
            pix = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 200, 200), 1)
            pix.clear_with(255)
            page.insert_image(page.rect, pixmap=pix)
            doc.save(path)
            doc.close()

            summary = reader_for_indexed_pages(str(path), {1})
            self.assertEqual(summary["reader"], "tesseract")
            self.assertEqual(summary["ocr_pages"], 1)


if __name__ == "__main__":
    unittest.main()
