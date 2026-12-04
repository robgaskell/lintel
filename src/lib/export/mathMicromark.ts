import type { Nodes, Root } from 'mdast';
import { mathFromMarkdown } from 'mdast-util-math';
import type {} from 'remark-parse';
import type { Data, Processor } from 'unified';

// micromark's own types are not a dependency (Ruling 43), so they are read off unified's.
type Extension = NonNullable<Data['micromarkExtensions']>[number];
type Construct = Exclude<NonNullable<Extension['text']>[string], unknown[] | undefined>;
type Tokenizer = Construct['tokenize'];
type Context = ThisParameterType<Tokenizer>;
type Effects = Parameters<Tokenizer>[0];
type State = Parameters<Tokenizer>[1];
type Code = Parameters<State>[0];
type Event = Context['events'][number];

/**
 * Word export's maths syntax: the same `$` rules as the preview's markdown-it rule in
 * render/math.ts, pinned by MATH_CASES. It emits the tokens mdast-util-math reads.
 */
export function lintelMath(): Extension {
  return { text: { [DOLLAR]: mathText }, flow: { [DOLLAR]: mathFlow } };
}

/** A remark plugin: maths in the parse, then math fences and table cells fixed up. */
export function remarkLintelMath(this: Processor): (tree: Root) => void {
  // Options passed to remark-parse are overridden, so extensions go into data, as remark-gfm does.
  const data = this.data();
  (data.micromarkExtensions ??= []).push(lintelMath());
  (data.fromMarkdownExtensions ??= []).push(mathFromMarkdown());
  return (tree) => fixUp(tree, false);
}

function fixUp(node: Nodes, inCell: boolean): void {
  if (node.type === 'inlineMath' && inCell) {
    // A table cell's `\|` is `|`, as in the preview (Ruling 45).
    node.value = node.value.replace(/\\\|/g, '|');
  }
  if (!('children' in node)) return;
  const children = node.children as Nodes[];
  children.forEach((child, i) => {
    if (child.type === 'code' && child.lang?.toLowerCase() === 'math') {
      children[i] = { type: 'math', meta: null, value: child.value, position: child.position };
    } else {
      fixUp(child, inCell || child.type === 'tableCell');
    }
  });
}

const DOLLAR = 0x24;
const BACKTICK = 0x60;
const BACKSLASH = 0x5c;
// micromark's codes: a tab is -2 then virtual spaces (-1); line endings are -5 to -3.
const TAB = -2;
const VIRTUAL_SPACE = -1;
const SPACE = 0x20;

const isEol = (code: Code) => code !== null && code < TAB;
// ASCII space and tab only (Ruling 11).
const isSpace = (code: Code) => code === SPACE || code === TAB || code === VIRTUAL_SPACE;
const isDigit = (code: Code) => code !== null && code >= 0x30 && code <= 0x39;

// micromark-util-types lists only core token names, so ours are cast here and nowhere else.
type Name =
  | 'mathText' | 'mathTextSequence' | 'mathTextData'
  | 'mathFlow' | 'mathFlowFence' | 'mathFlowFenceSequence' | 'mathFlowValue'
  | 'lineEnding' | 'linePrefix' | 'whitespace';

function enter(effects: Effects, name: Name): void {
  effects.enter(name as Parameters<Effects['enter']>[0]);
}

function exit(effects: Effects, name: Name): void {
  effects.exit(name as Parameters<Effects['exit']>[0]);
}

function typeOf(event: Event | undefined): string | undefined {
  return event?.[1].type;
}

/** One whole token of `name`, or nothing: a run of space and tab, at most `max` codes. */
function spaces(effects: Effects, next: State, name: Name, max = Infinity): State {
  let size = 0;
  return (code) => {
    if (!isSpace(code) || max < 1) return next(code);
    enter(effects, name);
    return run(code);
  };
  function run(code: Code): State | undefined {
    if (isSpace(code) && size < max) {
      size += 1;
      effects.consume(code);
      return run;
    }
    exit(effects, name);
    return next(code);
  }
}

// --- Inline: `$…$` and `$$…$$` -------------------------------------------------------------

const mathText: Construct = {
  name: 'mathText',
  tokenize: tokenizeMathText,
  // Only a run's first `$` may open, as markdown-it takes the whole run; `\$` is not part of one.
  previous(code) {
    return code !== DOLLAR || typeOf(this.events.at(-1)) === 'characterEscape';
  },
};

// Spaces before a line end belong to no formula (Ruling 47).
const spacesToEol: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    return spaces(effects, (code) => (isEol(code) ? ok(code) : nok(code)), 'whitespace');
  },
};

function tokenizeMathText(this: Context, effects: Effects, ok: State, nok: State): State {
  let size = 0;
  let closeSize = 0;
  let last: 'space' | 'eol' | 'other' = 'other';
  return start;

  function start(code: Code): State | undefined {
    enter(effects, 'mathText');
    enter(effects, 'mathTextSequence');
    return openRun(code);
  }

  function openRun(code: Code): State | undefined {
    if (code === DOLLAR) {
      size += 1;
      effects.consume(code);
      return openRun;
    }
    if (size > 2 || code === null || isSpace(code) || (size === 1 && isEol(code))) return nok(code);
    exit(effects, 'mathTextSequence');
    return inside(code);
  }

  // Any unescaped backtick cancels the formula (Rulings 12, 17), as does the end of the paragraph.
  function inside(code: Code): State | undefined {
    if (code === null || code === BACKTICK) return nok(code);
    if (code === DOLLAR) {
      enter(effects, 'mathTextSequence');
      return closeRun(code);
    }
    if (isEol(code)) {
      enter(effects, 'lineEnding');
      effects.consume(code);
      exit(effects, 'lineEnding');
      last = 'eol';
      return lineIndent;
    }
    if (isSpace(code)) return effects.check(spacesToEol, spaces(effects, inside, 'whitespace'), midSpace)(code);
    enter(effects, 'mathTextData');
    return data(code);
  }

  // A continuation line's indent is not part of the formula, but still counts as space before `$`.
  function lineIndent(code: Code): State | undefined {
    if (isSpace(code)) last = 'space';
    return spaces(effects, inside, 'whitespace')(code);
  }

  function midSpace(code: Code): State | undefined {
    enter(effects, 'mathTextData');
    last = 'space';
    return data(code);
  }

  function data(code: Code): State | undefined {
    if (isSpace(code) && last === 'space') {
      effects.consume(code);
      return data;
    }
    if (code === null || code === DOLLAR || code === BACKTICK || isEol(code) || isSpace(code)) {
      exit(effects, 'mathTextData');
      return inside(code);
    }
    effects.consume(code);
    last = 'other';
    return code === BACKSLASH ? escaped : data;
  }

  // `\` keeps the next `$`, backtick or `\` from counting, as markdown-it skips it.
  function escaped(code: Code): State | undefined {
    if (code === DOLLAR || code === BACKTICK || code === BACKSLASH) {
      effects.consume(code);
      return data;
    }
    return data(code);
  }

  // Only the next `$` run may close: same length, no space before, no digit after (a line end may touch `$$`).
  function closeRun(code: Code): State | undefined {
    if (code === DOLLAR) {
      closeSize += 1;
      effects.consume(code);
      return closeRun;
    }
    const blankBefore = last === 'space' || (last === 'eol' && size === 1);
    if (closeSize !== size || blankBefore || isDigit(code)) return nok(code);
    exit(effects, 'mathTextSequence');
    exit(effects, 'mathText');
    return ok(code);
  }
}

// --- Display: a `$$` line opens; a line that is or ends with `$$` closes (Ruling 10) ---------

const mathFlow: Construct = { name: 'mathFlow', tokenize: tokenizeMathFlow, concrete: true };

// A lazy line ends the block, as it ends a code fence.
const nonLazyLine: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    const self = this;
    return (code) => {
      if (code === null) return ok(code);
      enter(effects, 'lineEnding');
      effects.consume(code);
      exit(effects, 'lineEnding');
      return (next: Code) => (self.parser.lazy[self.now().line] ? nok(next) : ok(next));
    };
  },
};

// Optional space, `$$`, optional space, line end.
const fenceTail: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    let size = 0;
    return spaces(effects, (code) => {
      enter(effects, 'mathFlowFenceSequence');
      return run(code);
    }, 'whitespace');
    function run(code: Code): State | undefined {
      if (code === DOLLAR && size < 2) {
        size += 1;
        effects.consume(code);
        return run;
      }
      if (size < 2) return nok(code);
      exit(effects, 'mathFlowFenceSequence');
      return spaces(effects, (end) => (end === null || isEol(end) ? ok(end) : nok(end)), 'whitespace')(code);
    }
  },
};

// Indented under 4 columns; the line may still be blank.
const shallow: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    return spaces(effects, (code) => (isSpace(code) ? nok(code) : ok(code)), 'linePrefix', 3);
  },
};

function tokenizeMathFlow(this: Context, effects: Effects, ok: State, nok: State): State {
  const self = this;
  const tail = self.events.at(-1);
  const indent = tail && typeOf(tail) === 'linePrefix' ? tail[2].sliceSerialize(tail[1], true).length : 0;
  let size = 0;
  return start;

  // Never inside a paragraph or a table (Rulings 9, 46, 52).
  function start(code: Code): State | undefined {
    if (self.interrupt || continuesBlock(self)) return nok(code);
    enter(effects, 'mathFlow');
    enter(effects, 'mathFlowFence');
    enter(effects, 'mathFlowFenceSequence');
    return openRun(code);
  }

  function openRun(code: Code): State | undefined {
    if (code === DOLLAR) {
      size += 1;
      effects.consume(code);
      return openRun;
    }
    if (size !== 2) return nok(code);
    exit(effects, 'mathFlowFenceSequence');
    return spaces(effects, openEnd, 'whitespace')(code);
  }

  function openEnd(code: Code): State | undefined {
    if (code !== null && !isEol(code)) return nok(code);
    exit(effects, 'mathFlowFence');
    return lineEnd(code);
  }

  function lineEnd(code: Code): State | undefined {
    if (code === null) return done(code);
    return effects.attempt(nonLazyLine, lineStart, done)(code);
  }

  function lineStart(code: Code): State | undefined {
    return effects.attempt({ partial: true, tokenize: tokenizeClosingLine }, done, contentLine)(code);
  }

  function contentLine(code: Code): State | undefined {
    return spaces(effects, content, 'linePrefix', indent)(code);
  }

  function content(code: Code): State | undefined {
    if (code === null || isEol(code)) return lineEnd(code);
    enter(effects, 'mathFlowValue');
    return value(code);
  }

  function value(code: Code): State | undefined {
    if (code === null || isEol(code)) {
      exit(effects, 'mathFlowValue');
      return lineEnd(code);
    }
    effects.consume(code);
    return value;
  }

  function done(code: Code): State | undefined {
    exit(effects, 'mathFlow');
    return ok(code);
  }

  // Text before the closing `$$` is part of the formula.
  function tokenizeClosingLine(this: Context, effects: Effects, ok: State, nok: State): State {
    let inValue = false;
    return (code) => effects.check(shallow, spaces(effects, body, 'linePrefix', indent), nok)(code);

    function body(code: Code): State | undefined {
      if (code === null || isEol(code)) return nok(code);
      if (code === DOLLAR || isSpace(code)) return effects.check(fenceTail, fence, valueCode)(code);
      return valueCode(code);
    }

    function valueCode(code: Code): State | undefined {
      if (!inValue) enter(effects, 'mathFlowValue');
      inValue = true;
      effects.consume(code);
      return isSpace(code) ? spaceRun : body;
    }

    // A failed check at one space fails at the rest of its run too, so the run is taken at once.
    function spaceRun(code: Code): State | undefined {
      if (!isSpace(code)) return body(code);
      effects.consume(code);
      return spaceRun;
    }

    function fence(code: Code): State | undefined {
      if (inValue) exit(effects, 'mathFlowValue');
      enter(effects, 'mathFlowFence');
      return spaces(effects, sequence, 'whitespace')(code);
    }

    function sequence(code: Code): State | undefined {
      enter(effects, 'mathFlowFenceSequence');
      effects.consume(code);
      return (second: Code) => {
        effects.consume(second);
        exit(effects, 'mathFlowFenceSequence');
        return spaces(effects, fenceEnd, 'whitespace');
      };
    }

    function fenceEnd(code: Code): State | undefined {
      exit(effects, 'mathFlowFence');
      return ok(code);
    }
  }
}

// markdown-it reads a `$$` line after a table row as one more row. `content` straight above (a
// paragraph or link definition) means a table header interrupted it here; markdown-it keeps text.
function continuesBlock(self: Context): boolean {
  let i = self.events.length - 1;
  while (i >= 0 && ['lineEnding', 'linePrefix'].includes(typeOf(self.events[i]) ?? '')) i -= 1;
  const type = typeOf(self.events[i]);
  return type === 'tableHead' || type === 'tableRow' || type === 'content';
}
