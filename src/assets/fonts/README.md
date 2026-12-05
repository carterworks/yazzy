# OG image fonts

- `inter-latin-400-normal.ttf` and `LICENSE-inter.txt` come from
  `@fontsource/inter` 5.3.0.
- `noto-serif-latin-600-normal.ttf` and `LICENSE-noto-serif.txt` come from
  `@fontsource/noto-serif` 5.3.0.

Both were downloaded once from jsDelivr's fontsource CDN at those pinned
versions. They are SIL Open Font License 1.1; the license texts sit next to
them. Takumi reads the TTFs, so they are committed rather than fetched.

The right-to-left fonts came from the official Noto releases on GitHub and are
registered as extra faces of the same `Inter` and `Source Serif` families, each
with a `unicodeRange`, so only Arabic or Hebrew codepoints reach them.

| File                               | Release                                                                                           | Weight | Original |  Subset |
| :--------------------------------- | :------------------------------------------------------------------------------------------------ | :----- | -------: | ------: |
| `noto-naskh-arabic-600-normal.ttf` | [NotoNaskhArabic v2.021](https://github.com/notofonts/arabic/releases/tag/NotoNaskhArabic-v2.021) | 600    |  265,016 | 214,760 |
| `noto-sans-arabic-400-normal.ttf`  | [NotoSansArabic v2.013](https://github.com/notofonts/arabic/releases/tag/NotoSansArabic-v2.013)   | 400    |  234,892 | 195,404 |
| `noto-serif-hebrew-600-normal.ttf` | [NotoSerifHebrew v2.004](https://github.com/notofonts/hebrew/releases/tag/NotoSerifHebrew-v2.004) | 600    |   31,200 |  28,316 |
| `noto-sans-hebrew-400-normal.ttf`  | [NotoSansHebrew v3.001](https://github.com/notofonts/hebrew/releases/tag/NotoSansHebrew-v3.001)   | 400    |   26,860 |  24,304 |

Those are the hinted TTFs from each release's zip, renamed to match the existing
files. Each was subset with `uvx --from fonttools pyftsubset`, keeping the full
Arabic (U+0600–06FF, U+0750–077F, U+08A0–08FF) or Hebrew (U+0590–05FF) blocks,
the presentation forms (U+FB50–FDFF and U+FE70–FEFF for Arabic, U+FB1D–FB4F for
Hebrew), the bidi controls U+200C–200F, and a space. `--layout-features='*'`
keeps every shaping feature, including the Arabic `init`, `medi`, `fina` and
`rlig` forms, and middle-eastern digits stay inside the Arabic block
(U+0660–0669 and U+06F0–06F9). HarfBuzz produced the same clusters, advances and
offsets from each subset as from the original face.

Each release's `OFL.txt` is committed alongside its font as
`LICENSE-noto-<family>.txt`.
