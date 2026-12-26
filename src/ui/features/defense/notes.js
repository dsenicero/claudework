// GRIDIRON LAB - coaching notes for every coverage of the library, in plain English. Text only: the rules themselves
// come from src/defense/coverages.js (COVERAGES[*].description / ruleDoc) and docs/COVERAGES.md; these notes say what
// the call is good at and where it can be attacked, so the user knows what to look for in the replay.

const N = (strengths, weaknesses, watch) => Object.freeze({ strengths: Object.freeze(strengths), weaknesses: Object.freeze(weaknesses), watch });

export const COVERAGE_NOTES = Object.freeze({
  cover0: N(
    ['Five rushers: the quarterback has to throw on time.', 'Every receiver has a defender on him from the snap.', 'A low "rat" defender spies the quarterback and sits on shallow crossers.'],
    ['Nobody is deep: one missed tackle or one lost match-up is a touchdown.', 'Crossing routes and picks rub man defenders off.', 'The fastest receiver only has to beat one man.'],
    'Watch whether the rush arrives before the deepest route breaks open.'),
  cover1: N(
    ['Tight man coverage on all five receivers with a safety deep in the middle.', 'A spare defender in the low hole walls off crossers and helps on in-breaking routes.', 'Corners can funnel receivers inside toward the help.'],
    ['Only one deep safety: he cannot help on both sidelines.', 'Crossers, rubs and bunch formations create natural picks.', 'A linebacker can end up on a back or tight end he cannot run with.'],
    'Watch the free safety: whichever side he leans to, the other sideline is one-on-one.'),
  cover1_robber: N(
    ['Man coverage plus a safety sitting at 8-10 yards to jump digs and crossers.', 'Punishes a quarterback who stares down an in-breaking route.'],
    ['The robbing safety leaves the matchups, so a linebacker may cover a slot receiver.', 'Still only one deep safety; out-breaking and deep sideline routes are one-on-one.'],
    'Watch the strong safety: he reads the quarterback, so a look-off moves him.'),
  cover2: N(
    ['Five underneath defenders squeeze short and intermediate throws.', 'Corners jam the outside receivers and sit in the flats.', 'Two safeties over the top of both sidelines.'],
    ['The deep middle between the safeties is open (posts, seams from the slot).', 'The "hole shot" behind the corner and in front of the safety along the sideline.', 'Each safety has half the field: two vertical routes on one side stretch him.'],
    'Watch the gap between the two safeties when a slot receiver runs up the seam.'),
  cover2_man: N(
    ['Man defenders can trail underneath aggressively because two safeties are over the top.', 'Very hard to complete intermediate routes outside.'],
    ['Crossers and rubs still beat trailing defenders.', 'A back out of the backfield on a linebacker.', 'The deep middle between the safeties if a receiver wins inside.'],
    'Watch the trailing defenders: they give up the inside on purpose.'),
  tampa2: N(
    ['The middle linebacker runs to the deep middle, closing the Cover 2 hole.', 'Becomes a three-deep look after the snap while still showing two safeties.'],
    ['The short middle the linebacker just left is empty (shallow crossers, the back, a tight end sitting down).', 'A linebacker has to run 20 yards with a receiver: speed up the seam beats him.', 'The sideline hole shots of Cover 2 remain.'],
    'Watch the MIKE: he turns and runs at the snap. Compare with Cover 2, where he sits at 11 yards.'),
  cover3: N(
    ['Three deep defenders: hard to throw over the top.', 'Four underneath defenders with eyes on the quarterback.', 'Simple rules, few busts.'],
    ['Four verticals: three deep defenders against four deep routes stresses the free safety.', 'The curl and flat on the same side put one defender in conflict.', 'Seams between the deep thirds, and the deep out in front of a bailing corner.'],
    'Watch the curl-flat defender: he cannot take the curl and the flat at once.'),
  cover3_buzz: N(
    ['A safety drops into the hook area to take away digs and in-breaking routes.', 'Apex defenders can widen quickly to the flats.'],
    ['Same three-deep stress as Cover 3 against four verticals.', 'The safety arrives from depth, so quick inside throws can beat him to the spot.'],
    'Watch the strong safety come down inside at the snap.'),
  cover3_sky: N(
    ['A safety takes the flat, so the slot defender can stay inside on the hook-curl.', 'Good against quick throws to the strong-side flat.'],
    ['The safety has a long way to come down: a fast out can beat him there.', 'Same three-deep stress as Cover 3 against four verticals.'],
    'Watch the strong safety rotate down and outside at the snap.'),
  cover3_cloud: N(
    ['The strong corner squats in the flat and jams the outside receiver.', 'Takes away quick outside throws to the strong side.'],
    ['The safety has to get over the top of the corner in time: a fast go route can beat him.', 'Only three underneath defenders.'],
    'Watch the deep strong-side sideline behind the squatting corner.'),
  cover4_drop: N(
    ['Four deep defenders: almost nothing gets behind the defense.', 'Defenders face the quarterback and break on the throw.'],
    ['Only three underneath: the flats are given away.', 'Spot-droppers do not match routes, so receivers find the gaps between zones.', 'Checkdowns and quick outs are free yards.'],
    'Watch the flats and the checkdown: this call trades short gains for no big plays.'),
  quarters_match: N(
    ['Plays like man against vertical routes and like zone against short ones.', 'Safeties double the outside receiver when the slot stays short.', 'Four defenders can end up over the top.'],
    ['Each defender has to read a receiver correctly, after a recognition delay.', 'Pass-offs between defenders can be late or blown.', 'A slot going vertical holds the safety and leaves the corner alone on the post.', 'Flats are thin.'],
    'Watch the decision log for "locks", "robs" and pass-off events: that is the pattern matching at work.'),
  cover6: N(
    ['Quarters to the strong side handles the three-receiver side.', 'Cover 2 to the weak side with a squatting corner on the single receiver.'],
    ['The weak-side hole shot behind the squatting corner.', 'The deep middle where the quarter safety and the half safety meet.'],
    'Watch which side is which: quarters go to the passing strength.'),
  cover0_blitz: N(
    ['Six rushers: more than the protection can usually block.', 'Press man with inside leverage takes away the quick slant.'],
    ['No help anywhere: one receiver winning is a big play.', 'A quick throw, a screen or a pick route beats it before the rush arrives.'],
    'Watch time-to-throw against time-to-pressure.'),
  zone_blitz: N(
    ['Five rushers from unexpected places, with a lineman dropping into coverage.', 'Still three deep behind it, so mistakes are not fatal.', 'The dropping lineman sits where the quarterback expects to throw hot.'],
    ['Only three underneath defenders, one of them a lineman.', 'The side the pressure comes from gives up its curl and flat.'],
    'Watch the end who drops off the line, and the lane the blitzers come through.'),
});

/** Notes for a coverage id ({ strengths, weaknesses, watch }), or null when the id is unknown. */
export function coverageNotes(id) {
  return Object.prototype.hasOwnProperty.call(COVERAGE_NOTES, id) ? COVERAGE_NOTES[id] : null;
}

/** Plain-English one-liners for the fronts (docs/COVERAGES.md section 3). */
export const FRONT_NOTES = Object.freeze({
  even: 'Balanced four-man line: ends outside the tackles, tackles head-up on the guards.',
  over: 'Four-man line shifted to the strong side: a tackle on the strong guard\'s outside shoulder, the other on the centre.',
  under: 'Four-man line shifted away from the strength, with an outside backer walked up on the strong edge.',
  odd: 'Three-man line (nose over the centre, ends over the tackles) with both outside backers standing on the edges.',
  bear: 'Five on the line: nose over the centre, both guards covered, edges outside. Clogs the middle.',
  wide9: 'Ends lined up very wide for a speed rush around the corner; tackles inside.',
  tite: 'Three linemen squeezed inside the tackles, outside backers standing on the edges.',
  mint: 'Three linemen inside the tackles plus one stand-up edge on the weak side: a light box.',
});
