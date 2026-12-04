/**
 * The maths syntax contract. The preview's markdown-it rule and Word's micromark extension
 * must both find exactly these formulas, in this order. `source` is the text between the
 * delimiters, unchanged; `display` is true only for a `$$` block or a math fence.
 */
export const MATH_CASES: { input: string; formulas: { source: string; display: boolean }[] }[] = [
  // Inline maths in each kind of block.
  { input: '$E = mc^2$', formulas: [{ source: 'E = mc^2', display: false }] },
  { input: '$a$ and $b$', formulas: [{ source: 'a', display: false }, { source: 'b', display: false }] },
  { input: '- item $x$', formulas: [{ source: 'x', display: false }] },
  { input: '| a | b |\n| - | - |\n| $x$ | $y$ |', formulas: [{ source: 'x', display: false }, { source: 'y', display: false }] },
  { input: '> see $x$', formulas: [{ source: 'x', display: false }] },
  // A table cell's `\|` is a pipe, in a formula as in a code span.
  { input: '| a |\n| - |\n| $x\\|y$ |', formulas: [{ source: 'x|y', display: false }] },
  { input: '## Energy $E=mc^2$', formulas: [{ source: 'E=mc^2', display: false }] },
  { input: '*see $x$*', formulas: [{ source: 'x', display: false }] },
  { input: '[$x$](https://example.com)', formulas: [{ source: 'x', display: false }] },

  // No space inside the delimiters; no digit straight after the closer.
  { input: '$ x $', formulas: [] },
  { input: '$ x$', formulas: [] },
  { input: '$x $', formulas: [] },
  { input: 'costs $5 and $10 today', formulas: [] },
  { input: '$x$5', formulas: [] },
  { input: 'Tickets $5 for **adults**, $3 for children', formulas: [] },
  // Only the next `$` can close; a bad closer leaves the opener as text.
  { input: 'Pay $5 or $x$', formulas: [{ source: 'x', display: false }] },

  // Escapes and code.
  { input: '\\$5', formulas: [] },
  { input: '\\$x\\$', formulas: [] },
  { input: '$a\\$b$', formulas: [{ source: 'a\\$b', display: false }] },
  { input: '$\\{a\\} \\, \\\\$', formulas: [{ source: '\\{a\\} \\, \\\\', display: false }] },
  { input: '$a*b*c$', formulas: [{ source: 'a*b*c', display: false }] },
  { input: '`$x$`', formulas: [] },
  { input: 'Price $5 or `$x`', formulas: [] },
  { input: '$a `b` c$', formulas: [] },
  { input: '```\n$x$\n```', formulas: [] },
  { input: '    $x$', formulas: [] },

  // `$$…$$` in a line is inline (drawn in display style); runs must match; one line only.
  { input: 'Sum $$a$$ here', formulas: [{ source: 'a', display: false }] },
  { input: '$$a$$', formulas: [{ source: 'a', display: false }] },
  { input: '$a$$', formulas: [] },
  { input: '$$a$', formulas: [] },
  { input: '$$$x$$$', formulas: [] },
  { input: '$a\nb$', formulas: [] },

  // Display blocks: a line that is exactly `$$` opens and closes.
  { input: '$$\nx^2\n$$', formulas: [{ source: 'x^2', display: true }] },
  { input: '$$\na\n\nb\n$$', formulas: [{ source: 'a\n\nb', display: true }] },
  { input: '$$\n$$', formulas: [{ source: '', display: true }] },
  { input: '$$  \nx\n$$ ', formulas: [{ source: 'x', display: true }] },
  { input: '  $$\n  x\n  $$', formulas: [{ source: 'x', display: true }] },
  { input: '    $$\n    x\n    $$', formulas: [] },
  { input: '$$\n# Title\n$$', formulas: [{ source: '# Title', display: true }] },
  { input: 'text\n$$\nx\n$$\nafter', formulas: [{ source: 'x', display: true }] },
  { input: '$$\na\nb', formulas: [{ source: 'a\nb', display: true }] },
  { input: '$$\na\nb$$', formulas: [{ source: 'a\nb$$', display: true }] },
  { input: '$$$ to be won!', formulas: [] },
  { input: '$$ total', formulas: [] },
  { input: 'Pay\n$$ total', formulas: [] },
  { input: '- $$\n  x\n  $$', formulas: [{ source: 'x', display: true }] },
  { input: '- a\n\n  $$\n  x\n  $$', formulas: [{ source: 'x', display: true }] },
  { input: '> $$\n> x\n> $$', formulas: [{ source: 'x', display: true }] },
  {
    input: '$a$\n\n$$\nb\n$$\n\n$c$',
    formulas: [{ source: 'a', display: false }, { source: 'b', display: true }, { source: 'c', display: false }],
  },

  // Math fences, whatever the case of `math`.
  { input: '```math\nx\n```', formulas: [{ source: 'x', display: true }] },
  { input: '~~~Math\na\nb\n~~~', formulas: [{ source: 'a\nb', display: true }] },
];
