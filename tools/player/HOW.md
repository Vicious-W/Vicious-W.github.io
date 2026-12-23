# How to play

The game is already running in a browser window of its own, 1280×800, as sharp as on a 2560×1600 laptop.
You have a keyboard and a mouse. Between your commands the game's clock stands still: nothing happens while
you look and think, so it is as if you reacted at once.

    cd <this folder>
    node play.mjs "wait 5; press P 0.5; drag left 600 300 800 300 1"
    node play.mjs "click 200 300" --every=0.2

Moves, one after another, separated by `;` (at most 60 seconds of game time per command):

| move | what it does |
| --- | --- |
| `wait s` | do nothing for s seconds |
| `press KEY s` | hold a key for s seconds, then let go (without s: a tap). Two at once: `press A+B 2` |
| `down KEY`, `up KEY` | press a key and keep it down (over the next commands too), let it go. This is how to do two things at once: `down P; drag …; up P` |
| `move x y` | move the mouse |
| `click x y`, `click x y right`, `double x y` | click, click with another button, double click |
| `drag left x1 y1 x2 y2 s` | press a button (left, right or middle) at one place, move to another in s seconds, let go |
| `wheel n` | turn the wheel n notches where the mouse is: positive is away from you, negative towards you |
| `closeup x y w h` | an extra picture of a part of the screen at full sharpness |
| `snap` | an extra picture of the whole screen at that moment |
| `reload` | the browser's reload button; also what closing the page and opening it again another evening would be |

Every key works: A–Z, 0–9, Space, Enter, Esc, Tab, Shift, Ctrl, Alt, Left, Right, Up, Down, F1–F12, and so on.
(Whether the game does anything with them is another question.)

Each command prints where its picture is; look at it with your Read tool. The big part on top (1280×800) is what
is on the screen now, and its pixels are the mouse's coordinates. The small ones underneath are the moments
before it; `--every=0.2` asks for closer ones when something is fast (nine at most are shown).

What belongs to this tool and not to the game: the stopped clock; the stills instead of a moving picture (you
cannot judge how smoothly it runs); the missing sound (there is sound, but you cannot hear it, so leave it out);
and the mouse pointer, which is painted in (its shape is the game's own; it hides when the mouse rests).
If the game does not answer any more, `reload` it. If that does not help, stop and say so.
