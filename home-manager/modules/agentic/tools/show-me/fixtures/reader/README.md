# Reader fixture

Small root covering every viewer and reader feature. Used as the parity reference for the TypeScript foundation phase.

## Overview

This paragraph has **bold**, *italic*, `inline code` and a [link to the guide](docs/nested/deep/guide.md). It also links to [the HTML artifact](pages/artifact.html), [the feedback controller page](pages/controller.html) and [the Rust file](src/main.rs).

> [!NOTE]
> A note callout with a second line of text.

> [!WARNING]
> A warning callout.

> A plain quote that is not a callout.

## Diagram

```mermaid
flowchart LR
  Reader --> Server
  Server --> Files
  Files --> Reader
```

## Code fences

```rust
fn main() {
    let items = vec![1, 2, 3];
    println!("{}", items.iter().sum::<i32>());
}
```

```ts
export function add(a: number, b: number): number {
  return a + b;
}
```

```sh
echo "hello" | tr a-z A-Z
```

```
a fence with no language stays plain
```

```nosuchlang
an unknown language stays plain
```

## Images

![Remote logo](https://example.com/logo.png)

![Local pixel](assets/pixel.png)

## Table and list

| Kind | Viewer |
|---|---|
| Markdown | rendered |
| Image | img |

* first
* second
  * nested

### Deep heading

Text under a third level heading, so the outline has depth.
