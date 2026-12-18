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

## Tests
`node --test tests/takeoff.test.js` (15 tests) checks the shape weights, bar counts and laps, the overlap removal, counting each piece once, typical section repeats, the missing-support checks, the cost rollup, and each sample package's quantities and planted errors.
