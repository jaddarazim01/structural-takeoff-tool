# Structural Takeoff: Steel, Rebar and Concrete

A browser tool that turns what a structural drawing set shows into a priced quantity takeoff. You enter each sheet's members and schedules (framing plans, column schedule, typical sections, footing, pier, grade beam and slab schedules). The tool builds a 3D model from those entries and counts from the model, not from the sheets. So a beam that shows up on a plan and again in a section is counted once, and a typical section is repeated at every grid it applies to.

Open `index.html` in a browser. No build step and no server needed.

## What it does
- **3D model** (three.js): steel, joists, concrete and grids, with iso, plan and front views. Click a member to see its size, length, weight and every sheet it appears on.
- **Counts each piece once**: members are matched by role and end points, so a beam drawn on a plan and again in a section is counted once. A collinear piece inside a longer one counts as the same piece. When two sheets give different sizes for the same piece, it's flagged and you pick which one to use.
- **Drawing review**: beam or joist ends with nothing holding them up, columns with no footing, footings with no column, members that only show up in a section, and size conflicts. Each one is marked in the 3D view.
- **Steel**: W, S, M, HP, C, MC, WT weights read from the designation. Rectangular and round HSS, pipe, angles and plate are calculated from their dimensions. K-series joist weights come from the Vulcraft ASD table. For LH joists and joist girders you enter the lb/ft. Bridging, deck, shear studs, anchor rods and base plates are counted too.
- **Connections and welds**: shear tabs (bolts and weld), moment connections (CJP flange welds, using AISC flange widths), column splices, joist seat welds, base plates, cap plates and brace gussets. Weld LF and bolt counts are shown for reference. Connection plate weight is a % allowance (7.5% by default) that you can change.
- **Concrete**: footings, piers, concrete columns by story, beams, walls, grade beams, slabs on grade, elevated slabs and slabs on deck. Net CY after overlaps are removed (pier into footing, beam into column, slab over beams and walls). Also forms in SFCA, slab area, vapor retarder and finishing.
- **Typical floors**: a plan, beam or slab row can list several levels (L2, L3, ROOF) and is repeated at each one.
- **Rebar**: a bar list by mark, with bar counts from spacing and cover, laps at 40 bar diameters past stock length, hooks, ties and corner bars. Weights by size use ASTM A615 values. Welded wire fabric is figured by area with laps.
- **Pricing**: every unit cost can be edited. The sample rates are placeholders, not a market price.
- **Excel export**: Summary, Steel, Members, Connections, Concrete, Rebar and Review sheets. The formulas stay live, so a changed rate or waste % updates the totals.
- **Save and open projects** as JSON. Every input table also takes a CSV, and there's a template for each.

## What it doesn't do
It doesn't read PDFs or CAD files by itself. The quantities come from what you enter off the drawings. Automatic reading of drawing PDFs is a possible next step, but it isn't built.

## Sample drawing packages
Three made-up packages are built in, entered sheet by sheet the way a set reads (plans, schedules, sections and elevations). None of them is a real job. Each has drawing errors planted on purpose, and the review panel catches every one:
- **One-story steel warehouse**, 120' x 75' with a mezzanine: HSS and W columns, joist roof, braces. Planted: a column missing from the schedule, a column with no footing, a section that disagrees with the plan, and a girder that only shows up in a section.
- **Two-story steel medical office**, 90' x 60': moment frames with CJP flange welds, X-braced bays, spliced two-tier columns, a composite floor with studs and a joist roof. Planted: a moment frame elevation that disagrees with the plan, and a lower column missing from the schedule.
- **Three-story cast-in-place concrete office**, 72' x 48': one typical floor plan used for three levels, stacked concrete columns, beams with stirrups, two-mat elevated slabs and a stair core with shear walls. Planted: a footing missing from the schedule, and a core wall with no footing under it.

## Tested on real drawing sets

Two publicly posted bid sets were run through the tool, entering their schedules and framing as written on the sheets:

- **Ramapo College Student Center Phase 2**, structural bid set, March 2016: steel moment frames, spread and mat footings, piers, foundation walls, slab on grade.
- **Bastrop County (TX) Development Services office**, IFP structural set with Addendum 1: a pre-engineered metal building with steel roof framing, drilled shafts, grade beams, plinths and slab on grade.

What the real sets exposed, all fixed and covered by tests (`tests/takeoff.test.js`, the two "real set" tests):

1. Rebar written as `#5 @ 8" o/c EA WAY` or `#4 @ 14" O.C., EW` was read one way only, so footings and slabs lost half their bars. Every "each way" form is now read.
2. Count callouts such as `(6) #5 EA WAY`, `(3) #6`, `6 #8` and `(8)#7 VERTICAL DOWELS` were rejected, as were ties written with words (`#4 ties @ 10" O.C.`) and `No. 5` bars.
3. Sizes and elevations had to be decimal feet. Footing sizes, grid locations and levels now take feet and inches as drawn: `4'-6"`, `12' - 2 1/2"`, `(-0'-8")`, `BOD = 24'-7"`.
4. Shapes with drawn fractions (`HSS3x1½x¼`, `L6X3½X5/16`), mixed numbers in the legs (`HSS3X1-1/2X1/4`), double angles written `2-L3½x3x¼`, and pipe written `6" STD PIPE` had no weight.
5. Drilled shafts could not be entered: piers were square only, and a pier with no footing under it was flagged. Round piers (`30 DIA`) are now supported, and a round pier with a bottom level is a drilled shaft: round volume, circular ties, verticals for the full depth, no forms.
6. Members furnished by the metal building supplier (`PEMB COL (BY PEMB)`) were flagged as having no weight. Members marked by others (BY PEMB, BY OTHERS, NIC) are now modelled, so beams frame to them, but carry no weight or cost.
7. Footings had no top mat. A footing now takes `T&B` on its bars, or a separate top-bar callout for a mat that differs from the bottom.
8. Strip footings and grade beams were formed on one side only. Both faces are now counted. This raised the formwork in the three sample packages.
9. The 3D view drew round piers as boxes. They are now drawn as cylinders.

Still open: the public PDFs can be read for text but not measured, so grid spacings and member locations had to be taken from dimension strings where legible. Neither set was taken off end to end against a published quantity, because neither posting includes one. Cold-formed framing and metal building components are outside the tool's scope.

## Tests
`node --test tests/takeoff.test.js` (15 tests) checks the shape weights, bar counts and laps, the overlap removal, counting each piece once, typical section repeats, the missing-support checks, the cost rollup, and each sample package's quantities and planted errors.
