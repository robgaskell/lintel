/**
 * The maths syntax contract: the preview's markdown-it rule and Word's micromark extension must
 * both find exactly these formulas, in this order, and keep the same text around them.
 * `source` is the formula as markdown-it sees it: container prefixes and the block opener's
 * indent removed, and a table cell's `\|` as `|`. In an inline formula a line break with the spaces
 * and tabs around it is one `\n`; a display block keeps its lines as written.
 * `display` is true only for a `$$` block or a math fence. `text` is the document's
 * plain text with each formula as `[[M]]` and each run of spaces, tabs and line breaks as one space.
 */
export const MATH_CASES: MathCase[] = [
  // Inline maths in each kind of block.
  { input: '$E = mc^2$', formulas: [i('E = mc^2')], text: '[[M]]' },
  { input: '$a$ and $b$', formulas: [i('a'), i('b')], text: '[[M]] and [[M]]' },
  { input: '- item $x$', formulas: [i('x')], text: 'item [[M]]' },
  { input: '| a | b |\n| - | - |\n| $x$ | $y$ |', formulas: [i('x'), i('y')], text: 'a b [[M]] [[M]]' },
  { input: '> see $x$', formulas: [i('x')], text: 'see [[M]]' },
  { input: '| a |\n| - |\n| $x\\|y$ |', formulas: [i('x|y')], text: 'a [[M]]' },
  { input: '## Energy $E=mc^2$', formulas: [i('E=mc^2')], text: 'Energy [[M]]' },
  { input: '# H\n$$\nx\n$$', formulas: [d('x')], text: 'H [[M]]' },
  { input: '*see $x$*', formulas: [i('x')], text: 'see [[M]]' },
  { input: '[$x$](https://example.com)', formulas: [i('x')], text: '[[M]]' },
  { input: '---\nx: $$\n---\nbody $y$', formulas: [i('y')], text: 'body [[M]]' },

  // Space is only ASCII space, tab and line end; no digit straight after the closer.
  { input: '$ x $', formulas: [], text: '$ x $' },
  { input: '$ x$', formulas: [], text: '$ x$' },
  { input: '$x $', formulas: [], text: '$x $' },
  { input: '$\tx$', formulas: [], text: '$ x$' },
  { input: '$x\t$', formulas: [], text: '$x $' },
  { input: 'a $ x$', formulas: [i(' x')], text: 'a [[M]]' },
  { input: 'a $x $', formulas: [i('x ')], text: 'a [[M]]' },
  { input: 'costs $5 and $10 today', formulas: [], text: 'costs $5 and $10 today' },
  { input: '$x$5', formulas: [], text: '$x$5' },
  { input: 'Tickets $5 for **adults**, $3 for children', formulas: [], text: 'Tickets $5 for adults, $3 for children' },
  // Only the next `$` run can close; a bad closer leaves the opener as text.
  { input: 'Pay $5 or $x$', formulas: [i('x')], text: 'Pay $5 or [[M]]' },
  { input: '$a$b$', formulas: [i('a')], text: '[[M]]b$' },
  { input: 'Set $HOME/$USER and run', formulas: [i('HOME/')], text: 'Set [[M]]USER and run' },
  { input: 'The fee is $5, and the tip is 10$ more', formulas: [i('5, and the tip is 10')], text: 'The fee is [[M]] more' },

  // Escapes, code and other inline syntax.
  { input: '\\$5', formulas: [], text: '$5' },
  { input: '\\$x\\$', formulas: [], text: '$x$' },
  { input: '$a\\$b$', formulas: [i('a\\$b')], text: '[[M]]' },
  // An escaped backtick is TeX, so it does not cancel the formula (Ruling 17).
  { input: '$a\\`b$', formulas: [i('a\\`b')], text: '[[M]]' },
  { input: '$a\\|b$', formulas: [i('a\\|b')], text: '[[M]]' },
  { input: '\\$$x$', formulas: [i('x')], text: '$[[M]]' },
  { input: '$\\{a\\} \\, \\\\$', formulas: [i('\\{a\\} \\, \\\\')], text: '[[M]]' },
  { input: '$a*b*c$', formulas: [i('a*b*c')], text: '[[M]]' },
  { input: '$a&amp;b$', formulas: [i('a&amp;b')], text: '[[M]]' },
  { input: '[a $b](u) c$', formulas: [i('b](u) c')], text: '[a [[M]]' },
  { input: '*a $b* c$', formulas: [i('b* c')], text: '*a [[M]]' },
  { input: '`$x$`', formulas: [], text: '$x$' },
  { input: 'Price $5 or `$x`', formulas: [], text: 'Price $5 or $x' },
  { input: '$a `b` c$', formulas: [], text: '$a b c$' },
  { input: '$a ` b$', formulas: [], text: '$a ` b$' },
  { input: '```\n$x$\n```', formulas: [], text: '$x$' },
  { input: '    $x$', formulas: [], text: '$x$' },
  { input: 'see https://a.com/$x$ now', formulas: [], text: 'see https://a.com/$x$ now' },
  { input: 'see <https://a.com/$x$> now', formulas: [], text: 'see https://a.com/$x$ now' },
  { input: 'see www.a.com/$x$ now', formulas: [i('x')], text: 'see www.a.com/[[M]] now' },
  { input: 'a http://$x$ b', formulas: [], text: 'a http://$x$ b' },
  { input: '| a | b |\n| - | - |\n| $a \\\\| b$ | y |', formulas: [i('a \\| b')], text: 'a b [[M]] y' },

  // `$$…$$` in a line is inline, drawn in display style; runs must match.
  { input: 'Sum $$a$$ here', formulas: [i('a')], text: 'Sum [[M]] here' },
  { input: '$$a$$', formulas: [i('a')], text: '[[M]]' },
  { input: 'Sum $$ a $$', formulas: [], text: 'Sum $$ a $$' },
  { input: '$a$$', formulas: [], text: '$a$$' },
  { input: '$$a$', formulas: [], text: '$$a$' },
  { input: '$$$x$$$', formulas: [], text: '$$$x$$$' },

  // Line breaks inside a paragraph (Rulings 8, 9, 13). A line end is space next to `$`, not `$$`.
  { input: 'a $x + y\n= z$ wrapped', formulas: [i('x + y\n= z')], text: 'a [[M]] wrapped' },
  { input: 'a $x +\n   y$', formulas: [i('x +\ny')], text: 'a [[M]]' },
  { input: '$a  \nb$', formulas: [i('a\nb')], text: '[[M]]' },
  { input: '$a\\\nb$', formulas: [i('a\\\nb')], text: '[[M]]' },
  { input: '> $a\n> b$', formulas: [i('a\nb')], text: '[[M]]' },
  { input: '- $a\n  b$', formulas: [i('a\nb')], text: '[[M]]' },
  { input: '$a\n\nb$', formulas: [], text: '$a b$' },
  { input: '$\nx$', formulas: [], text: '$ x$' },
  { input: '$x\n$', formulas: [], text: '$x $' },
  { input: 'text\n$$\nx\n$$\nafter', formulas: [i('\nx\n')], text: 'text [[M]] after' },
  { input: '$$a +\n$$', formulas: [i('a +\n')], text: '[[M]]' },
  { input: '$$x\n$$', formulas: [i('x\n')], text: '[[M]]' },
  { input: 'Pay\n$$ total', formulas: [], text: 'Pay $$ total' },

  // Display blocks start a block; a line that is `$$`, or ends with `$$`, closes them (Ruling 10).
  { input: '$$\nx^2\n$$', formulas: [d('x^2')], text: '[[M]]' },
  { input: '$$\na\n\nb\n$$', formulas: [d('a\n\nb')], text: '[[M]]' },
  { input: '$$\n$$', formulas: [d('')], text: '[[M]]' },
  { input: '$$  \nx\n$$ ', formulas: [d('x')], text: '[[M]]' },
  { input: '  $$\n  x\n  $$', formulas: [d('x')], text: '[[M]]' },
  { input: '  $$\n  x$$', formulas: [d('x')], text: '[[M]]' },
  { input: '    $$\n    x\n    $$', formulas: [], text: '$$ x $$' },
  { input: '$$\nx\n    $$\ny\n$$', formulas: [d('x\n    $$\ny')], text: '[[M]]' },
  { input: '$$\n# Title\n$$', formulas: [d('# Title')], text: '[[M]]' },
  { input: '$$\na\nb$$', formulas: [d('a\nb')], text: '[[M]]' },
  { input: '$$\na\nb $$\nafter', formulas: [d('a\nb')], text: '[[M]] after' },
  { input: '$$\na\n    b$$', formulas: [d('a\n    b$$')], text: '[[M]]' },
  { input: '$$\na\nb', formulas: [d('a\nb')], text: '[[M]]' },
  { input: '$$$ to be won!', formulas: [], text: '$$$ to be won!' },
  { input: '$$ total', formulas: [], text: '$$ total' },
  { input: '| a |\n| - |\n| b |\n$$\nx\n$$', formulas: [], text: 'a b $$ x $$' },
  // A `$$` line GFM would read as a table header still does not start a block (Ruling 52).
  { input: 'Let\n$$\n|-|\n\nAfter $y$.', formulas: [i('y')], text: 'Let $$ |-| After [[M]].' },
  { input: '- a\n  $$\n  |-|\n  x\n  $$', formulas: [i('\n|-|\nx\n')], text: 'a [[M]]' },
  { input: '> a\n> $$\n> |-|\n> x', formulas: [], text: 'a $$ |-| x' },
  // A link definition straight above a `$$` block (Rulings 56, 57).
  { input: '[a]: u\n$$\nx\n$$', formulas: [d('x')], text: '[[M]]' },
  { input: '[a]: u\n$$\n  |-|', formulas: [d('  |-|')], text: '[[M]]' },
  { input: '- $$\n  x\n  $$', formulas: [d('x')], text: '[[M]]' },
  { input: '- a\n\n  $$\n  x\n  $$', formulas: [d('x')], text: 'a [[M]]' },
  { input: '> $$\n> x\n> $$', formulas: [d('x')], text: '[[M]]' },
  // A block ends with its list item or quote; a lazy line does not continue it.
  { input: '- $$\n  x\nrest $y$', formulas: [d('x'), i('y')], text: '[[M]] rest [[M]]' },
  { input: '> $$\n> x\n$$\nrest', formulas: [d('x'), d('rest')], text: '[[M]] [[M]]' },
  { input: '- a\n  $$\n  x\n$$\nrest\n\n# Heading', formulas: [i('\nx\n')], text: 'a [[M]] rest Heading' },
  { input: '$a$\n\n$$\nb\n$$\n\n$c$', formulas: [i('a'), d('b'), i('c')], text: '[[M]] [[M]] [[M]]' },

  // Math fences, whatever the case of `math`.
  { input: '```math\nx\n```', formulas: [d('x')], text: '[[M]]' },
  { input: '~~~Math\na\nb\n~~~', formulas: [d('a\nb')], text: '[[M]]' },
  { input: '```math\n  x \n```', formulas: [d('  x ')], text: '[[M]]' },
];

export type MathCase = { input: string; formulas: { source: string; display: boolean }[]; text: string };

function i(source: string) {
  return { source, display: false };
}

function d(source: string) {
  return { source, display: true };
}
