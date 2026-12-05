---
event: Little Puddingford Summer Fête
date: 2027-07-17
tags: [sample, cake, bunting]
---

# The Little Puddingford Summer Fête

Welcome to the fête programme. This file shows everything Lintel can draw. Open
it in **Split** to see the Markdown and the page side by side, or in **Read** to
see the page alone.

![A string of bunting](images/bunting.svg)

## Words on the page

Text can be **bold**, *italic*, ***both***, or ~~crossed out~~. A word in
backticks, such as `jam`, keeps its exact letters.

A line that ends with two spaces  
carries on just below, in the same paragraph.

Links go to [another page](https://example.com) or to a heading in this file,
such as [the cake vote](#the-cake-vote).

> The fête has been rained off only once, in 1987, when the tea tent blew into
> the duck pond.
>
> > The ducks were delighted.
> >
> > — The parish newsletter

---

## Lists

The tombola prizes, best first:

1. A hamper of local cheese
2. A year of free haircuts
   - from Shears & Tears, on the high street
   - trims only; no perms
3. A slightly used garden gnome

Things to bring:

- A hat
- Coins for the coconut shy
- Patience for the queue at the cake stall

Jobs for the morning:

- [x] Put up the bunting
- [x] Count the raffle tickets
- [ ] Find the missing tent peg
- [ ] Persuade the vicar to judge the dog show

## The cake vote

| Cake             | Baker        | Votes | Price |
| :--------------- | :----------- | ----: | :---: |
| Lemon drizzle    | Mrs Okafor   |    42 |  £2   |
| Victoria sponge  | Mr Hale      |    37 |  £2   |
| Carrot cake      | The Twins    |    19 | £1.50 |
| Mystery traybake | Nobody knows |     3 |  50p  |

```mermaid
pie title Votes for best cake
  "Lemon drizzle" : 42
  "Victoria sponge" : 37
  "Carrot cake" : 19
  "Mystery traybake" : 3
```

## How the day runs

```mermaid
flowchart LR
  A[Gates open] --> B{Raining?}
  B -- No --> C[Dog show on the green]
  B -- Yes --> D[Dog show in the village hall]
  C --> E[Tea and cake]
  D --> E
  E --> F[Tug of war]
```

```mermaid
sequenceDiagram
  participant Visitor
  participant Stall as Cake stall
  Visitor->>Stall: One slice of lemon drizzle, please
  Stall-->>Visitor: That's £2
  Visitor->>Stall: And a second slice for later
  Stall-->>Visitor: Nobody ever saves it for later
```

## The prize scone recipe

A block with a language name gets colours for that language:

```yaml
recipe: Prize scones
makes: 8
ingredients:
  self-raising flour: 225g
  butter: 55g
  sugar: 25g
  milk: 150ml
oven: 220C for 12 minutes
```

A block without one keeps its spacing exactly:

```text
  Tug of war results
  ------------------
  Farmers ...... 2
  Firefighters . 1
```

## Sums in the tea tent

A formula goes between dollar signs. Cut a round cake into 12 equal slices, and
each slice has an angle of $360^\circ \div 12 = 30^\circ$ at the middle.

Two dollar signs on lines of their own make a formula on its own line. The tea
tent is a circle 8 metres across, so its floor is:

$$
A = \pi r^2 = \pi \times 4^2 \approx 50.3\,\text{m}^2
$$

A block marked `math` does the same. If one tombola ticket in five wins a prize,
your chance of winning something with three tickets is:

```math
P = 1 - \left(\frac{4}{5}\right)^3 = \frac{61}{125} \approx 49\%
```

## Small extras

<!-- markdownlint-disable MD033 -->
The next lines use HTML, which Markdown allows. This comment turns off the
linter's warning about it, from here to the next comment.

Press <kbd>Ctrl</kbd> + <kbd>F</kbd> to find a word. Water is H<sub>2</sub>O,
and the giant marrow came 1<sup>st</sup>. Last year's winner is
<mark>still sulking</mark>.

<details>
<summary>Who won the dog show</summary>

A sausage dog called Gerald, for the third year running. The judges say it was
the waddle that did it.

</details>
<!-- markdownlint-enable MD033 -->

### Headings go down to six levels

#### Level four

##### Level five

###### Level six

## Try the linter

The two lines below break lint rules on purpose. Each gets a wavy underline.
Put the cursor on one and press **Alt+Enter** (**Option+Enter** on a Mac) to
see its fix, or open the warning list from the status bar.

* This list uses a star, but the lists above use a dash.

Tickets are on sale at https://example.com/tickets until Friday.
