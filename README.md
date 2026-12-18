# Structural Takeoff: Steel, Rebar and Concrete

A browser tool that turns what a structural drawing set shows into a priced quantity takeoff. You enter each sheet's members and schedules (framing plans, column schedule, typical sections, footing, pier, grade beam and slab schedules). The tool builds a 3D model from those entries and counts from the model, not from the sheets. So a beam that shows up on a plan and again in a section is counted once, and a typical section is repeated at every grid it applies to.

Open `index.html` in a browser. No build step and no server needed.

## What it does
- **3D model** (three.js): steel, joists, concrete and grids, with iso, plan and front views. Click a member to see its size, length, weight and every sheet it appears on.
- **Counts each piece once**: members are matched by role and end points, so a beam drawn on a plan and again in a section is counted once. A collinear piece inside a longer one counts as the same piece. When two sheets give different sizes for the same piece, it's flagged and you pick which one to use.
- **Drawing review**: beam or joist ends with nothing holding them up, columns with no footing, footings with no column, members that only show up in a section, and size conflicts. Each one is marked in the 3D view.
- **Steel**: W, S, M, HP, C, MC, WT weights read from the designation. Rectangular and round HSS, pipe, angles and plate are calculated from their dimensions. K-series joist weights come from the Vulcraft ASD table. For LH joists and joist girders you enter the lb/ft. Bridging, deck, shear studs, anchor rods and base plates are counted too.
- **Connections and welds**: shear tabs (bolts and weld), joist seat welds, base plates, cap plates and brace gussets. Weld LF and bolt counts are shown for reference. Connection plate weight is a % allowance (7.5% by default) that you can change.
- **Concrete**: net CY after overlaps are removed (pier into footing, footing into grade beam, slab over thickened edges). Also forms in SFCA, slab area, vapor retarder and finishing.
- **Rebar**: a bar list by mark, with bar counts from spacing and cover, laps at 40 bar diameters past stock length, hooks, ties and corner bars. Weights by size use ASTM A615 values. Welded wire fabric is figured by area with laps.
- **Pricing**: every unit cost can be edited. The sample rates are placeholders, not a market price.
- **Excel export**: Summary, Steel, Members, Connections, Concrete, Rebar and Review sheets. The formulas stay live, so a changed rate or waste % updates the totals.
- **Save and open projects** as JSON. Every input table also takes a CSV, and there's a template for each.

## What it doesn't do
It doesn't read PDFs or CAD files by itself. The quantities come from what you enter off the drawings. Automatic reading of drawing PDFs is a possible next step, but it isn't built.

## Sample project
The built-in sample is a made-up 120' x 75' steel warehouse with a mezzanine. It isn't a real job. A few drawing errors are planted in it on purpose so the review panel has something to catch: a column missing from the schedule, a column with no footing, a section that doesn't match the plan, and a girder that only shows up in a section.

## Tests
`node --test tests/takeoff.test.js` checks the shape weights, bar counts and laps, the overlap removal, counting each piece once, typical section repeats, the missing-support checks, and the cost rollup.
