// Centralized Nom outfit renderer. Every garment is drawn from rig anchors (shoulders, torso, waist, belly, hips) so the same
// hoodie/jersey/overalls visibly fit Classic, Marshmallow, Jelly Bean, Dumpling, Cloud, Droplet and every body state
// (normal / full / bloated / slim). Garments are clipped by the body silhouette by the caller. Add outfits here only.
//
// Shared "fabric kit" applied to every outfit for a premium stylized-cosmetic read: hem band, fabric sheen on the upper
// chest, side shading, neckline trim. Per-outfit details stay bold and simple (no realism) — silhouette + a few strong details.
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { Icon } from "./ui";
import type { NomRig } from "./nom-rig";

// Illustration palette: identical in light and dark mode on purpose.
const P = { ink: "#2B2D42", white: "#FFFFFF", cheese: "#FFD166", coral: "#FF7369", blue: "#507DC4", denim: "#355E9C", mint: "#8FE3C6", purple: "#9A7EE8", silver: "#D7DFED", slate: "#8D99AE", navy: "#3A4A6B", water: "#4CC9F0", red: "#E63946", gold: "#E5B62E", cream: "#FFF4E6", orange: "#FF8C42", green: "#6BCB77", broccoli: "#4C9A2A", wizard: "#7B5CD6", pink: "#FF6FAE" };
const FABRIC: Record<string, string> = {
  outfit_hoodie: P.slate, outfit_gym: P.ink, outfit_business: P.navy, outfit_chef: P.white, outfit_athlete: P.water, outfit_denim: P.blue, outfit_pajamas: P.purple, outfit_astronaut: P.white, outfit_superhero: P.blue, outfit_pirate: P.cream,
  outfit_varsity: P.navy, outfit_tuxedo: P.ink, outfit_basketball: P.orange, outfit_tracksuit: P.blue, outfit_ninja: P.ink, outfit_knight: P.silver, outfit_wizard: P.wizard, outfit_dino: P.green, outfit_broccoli: P.broccoli, outfit_carbs: P.white, outfit_cheatday: P.cheese,
};
// Sleeve colour drawn onto Nom's arms (null = sleeveless: tank, overalls over bare arms, …).
const SLEEVE: Record<string, string | null> = {
  outfit_hoodie: P.slate, outfit_gym: null, outfit_business: P.navy, outfit_chef: P.white, outfit_athlete: P.white, outfit_denim: null, outfit_pajamas: P.purple, outfit_astronaut: P.white, outfit_superhero: P.blue, outfit_pirate: P.cream,
  outfit_varsity: P.cream, outfit_tuxedo: P.ink, outfit_basketball: null, outfit_tracksuit: P.blue, outfit_ninja: P.ink, outfit_knight: P.silver, outfit_wizard: P.wizard, outfit_dino: P.green, outfit_broccoli: P.broccoli, outfit_carbs: P.white, outfit_cheatday: P.cheese,
};
const LIGHT = new Set(["outfit_chef", "outfit_astronaut", "outfit_pirate", "outfit_knight", "outfit_carbs", "outfit_cheatday"]);
export const OUTFIT_IDS = Object.keys(FABRIC);
export function outfitSleeve(outfit: string): string | null { return SLEEVE[outfit] ?? null; }
export function outfitFabric(outfit: string): string | null { return FABRIC[outfit] ?? null; }

export type OutfitProps = { rig: NomRig; outfit: string; skin: string; u: number };

/** Draws the equipped outfit inside a body-sized canvas. Returns null for outfit_none / unknown ids. */
export function NomOutfit({ rig, outfit, skin, u }: OutfitProps) {
  const fabric = FABRIC[outfit];
  if (!fabric) return null;
  const { width: W, height: H, centerX: cx, torsoTop, waistY, bellyY, shoulderL, shoulderR, hipL, hipR, bellyBulge } = rig;
  const chest = shoulderR - shoulderL;
  const hips = hipR - hipL;
  const neck = outfit === "outfit_gym" || outfit === "outfit_basketball" ? { w: chest * 0.55, h: 10 } : outfit === "outfit_business" || outfit === "outfit_tuxedo" ? { w: chest * 0.42, h: 12 } : outfit === "outfit_pirate" ? { w: chest * 0.5, h: 9 } : { w: chest * 0.5, h: 6 };
  const bib = outfit === "outfit_denim";
  const top = bib ? torsoTop - 1 : torsoTop;
  const light = LIGHT.has(outfit);
  const hemDark = light ? P.silver : P.ink;
  return (
    <View pointerEvents="none" style={[s.canvas, { width: W, height: H, transform: [{ scale: u }] }]} testID="nom-outfit">
      {/* garment body: hem sits at the hips so it reads as clothing, not a floor */}
      <View style={[s.abs, { top, left: 0, width: W, height: H - top, backgroundColor: fabric }]} />
      {/* fabric kit: sheen (upper-left chest), side shading, hem band */}
      <View style={[s.abs, { top: top + 3, left: shoulderL - 2, width: chest * 0.32, height: 7, borderRadius: 6, backgroundColor: P.white, opacity: light ? 0.55 : 0.18, transform: [{ rotate: "-14deg" }] }]} />
      <View style={[s.abs, { top: top + 2, left: hipL - 6, width: 5, height: H - top - 6, borderRadius: 3, backgroundColor: P.ink, opacity: light ? 0.08 : 0.14 }]} />
      <View style={[s.abs, { top: top + 2, left: hipR + 1, width: 5, height: H - top - 6, borderRadius: 3, backgroundColor: P.ink, opacity: light ? 0.08 : 0.14 }]} />
      <View style={[s.abs, { top: H - 5, left: 0, width: W, height: 5, backgroundColor: hemDark, opacity: light ? 0.5 : 0.22 }]} />
      {/* neckline scoop shows skin, so the garment is "worn" rather than a band; ribbed trim around it */}
      {!bib && <View style={[s.abs, { top: top - neck.h / 2 - 1.2, left: cx - neck.w / 2 - 1.2, width: neck.w + 2.4, height: neck.h + 2.4, borderRadius: neck.h, backgroundColor: hemDark, opacity: light ? 0.35 : 0.3 }]} />}
      {!bib && <View style={[s.abs, { top: top - neck.h / 2, left: cx - neck.w / 2, width: neck.w, height: neck.h, borderRadius: neck.h, backgroundColor: skin }]} />}
      {/* fabric stretched over a fuller tummy: soft highlight + tighter hem; slim body gets a loose fold */}
      {bellyBulge > 0 && <View style={[s.abs, { top: bellyY - 5, left: cx - hips * 0.32, width: hips * 0.64, height: 10 + bellyBulge, borderRadius: 12, backgroundColor: P.white, opacity: light ? 0 : 0.14 }]} />}
      {bellyBulge > 0 && <View style={[s.abs, { top: waistY + 4, left: hipL, width: hips, height: 1.5, backgroundColor: P.ink, opacity: 0.18 }]} />}
      {bellyBulge < 0 && <View style={[s.abs, { top: bellyY, left: cx + 4, width: 1.5, height: H - bellyY - 6, backgroundColor: P.ink, opacity: 0.15, transform: [{ rotate: "6deg" }] }]} />}

      {outfit === "outfit_hoodie" && <>
        {/* hood lying on the shoulders, drawstrings with aglets, kangaroo pocket with stitched edge */}
        <View style={[s.abs, { top: top - 4, left: cx - neck.w / 2 - 6, width: neck.w + 12, height: 9, borderRadius: 9, backgroundColor: P.ink, opacity: 0.22 }]} />
        {[-3.5, 3.5].map(dx => <View key={dx} style={[s.abs, { top: top + 1, left: cx + dx - 1, width: 2, height: 12, borderRadius: 1, backgroundColor: P.white, opacity: 0.85 }]} />)}
        {[-3.5, 3.5].map(dx => <View key={`a${dx}`} style={[s.abs, { top: top + 12, left: cx + dx - 1.2, width: 2.4, height: 3, borderRadius: 1, backgroundColor: P.silver }]} />)}
        <View style={[s.abs, { top: bellyY - 1, left: cx - hips * 0.3, width: hips * 0.6, height: 10, borderTopLeftRadius: 2, borderTopRightRadius: 2, borderBottomLeftRadius: 6, borderBottomRightRadius: 6, backgroundColor: P.ink, opacity: 0.1 }]} />
        <View style={[s.abs, { top: bellyY - 1, left: cx - hips * 0.3, width: hips * 0.6, height: 10, borderTopLeftRadius: 2, borderTopRightRadius: 2, borderBottomLeftRadius: 6, borderBottomRightRadius: 6, borderWidth: 1.2, borderColor: P.ink, opacity: 0.35, borderStyle: "dashed" }]} />
      </>}
      {outfit === "outfit_gym" && <>
        {/* racer-back tank: coral panel + white piping + tiny number tag */}
        <View style={[s.abs, { top, left: cx - chest * 0.2, width: chest * 0.4, height: H - top, backgroundColor: P.coral, borderTopLeftRadius: 8, borderTopRightRadius: 8 }]} />
        <View style={[s.abs, { top, left: cx - chest * 0.2 - 1.2, width: 1.2, height: H - top, backgroundColor: P.white, opacity: 0.7 }]} />
        <View style={[s.abs, { top, left: cx + chest * 0.2, width: 1.2, height: H - top, backgroundColor: P.white, opacity: 0.7 }]} />
        <View style={[s.abs, { top: bellyY - 2, left: cx - 4, width: 8, height: 5, borderRadius: 1.5, backgroundColor: P.white }]}><View style={{ marginTop: 1.2, alignSelf: "center", width: 2, height: 2.6, borderRadius: 1, backgroundColor: P.ink }} /></View>
      </>}
      {outfit === "outfit_business" && <>
        {/* lapels, shirt, tie with knot, pocket square, buttons */}
        <View style={[s.abs, { top: top - 1, left: cx - 5, width: 10, height: Math.max(14, waistY - top), backgroundColor: P.white }]} />
        {[-1, 1].map(dir => <View key={dir} style={[s.abs, { top: top - 2, left: cx + (dir < 0 ? -neck.w / 2 - 3 : neck.w / 2 - 5), width: 8, height: 14, backgroundColor: P.ink, opacity: 0.45, transform: [{ rotate: `${dir * 28}deg` }], borderRadius: 2 }]} />)}
        <View style={[s.abs, { top: top + 1, left: cx - 2.5, width: 5, height: 4, borderRadius: 1.5, backgroundColor: P.red }]} />
        <View style={[s.abs, { top: top + 4, left: cx - 2, width: 4, height: Math.max(10, waistY - top - 6), borderRadius: 2, backgroundColor: P.red }]} />
        <View style={[s.abs, { top: top + 5, left: shoulderL + 2, width: 6, height: 2.5, borderRadius: 1, backgroundColor: P.coral }]} />
        {[0, 1].map(i => <View key={i} style={[s.abs, { top: bellyY + 1 + i * 5, left: cx + 6, width: 2.2, height: 2.2, borderRadius: 2, backgroundColor: P.gold }]} />)}
      </>}
      {outfit === "outfit_chef" && <>
        {/* double-breasted whites: collar band, two button rows, knotted neckerchief */}
        <View style={[s.abs, { top: top + 1, left: 0, width: W, height: 3, backgroundColor: P.silver }]} />
        <View style={[s.abs, { top: top - 2, left: cx - neck.w / 2 - 3, width: neck.w + 6, height: 6, borderRadius: 6, backgroundColor: P.coral }]} />
        <View style={[s.abs, { top: top + 3, left: cx - 2, width: 4, height: 5, borderRadius: 2, backgroundColor: P.coral }]} />
        {[0, 1, 2].map(i => [-5.5, 5.5].map(dx => <View key={`${i}${dx}`} style={[s.abs, { top: top + 9 + i * 6, left: cx + dx - 1.6, width: 3.2, height: 3.2, borderRadius: 2, backgroundColor: P.ink }]} />))}
        <View style={[s.abs, { top: top + 7, left: cx - 0.6, width: 1.2, height: H - top - 12, backgroundColor: P.silver }]} />
      </>}
      {outfit === "outfit_athlete" && <>
        {/* jersey: chest stripe, collar, number 1, sponsor dash */}
        <View style={[s.abs, { top: top + 7, left: 0, width: W, height: 4, backgroundColor: P.white }]} />
        <View style={[s.abs, { top: top + 12, left: 0, width: W, height: 1.5, backgroundColor: P.ink, opacity: 0.25 }]} />
        <View style={[s.abs, { top: top + 15, left: cx - 3, width: 6, height: 10, borderRadius: 1.5, backgroundColor: P.white }]}><View style={{ position: "absolute", top: 2, left: 2.2, width: 1.8, height: 6, borderRadius: 1, backgroundColor: P.ink }} /></View>
        <View style={[s.abs, { top: top + 2, left: shoulderL + 1, width: 7, height: 2, borderRadius: 1, backgroundColor: P.ink, opacity: 0.4 }]} />
      </>}
      {outfit === "outfit_denim" && <>
        {/* overalls: bib with chest pocket, straps with brass buttons, double top-stitching, hip pocket */}
        <View style={[s.abs, { top: top - 4, left: cx - chest * 0.3, width: chest * 0.6, height: 8, backgroundColor: P.blue, borderTopLeftRadius: 3, borderTopRightRadius: 3 }]} />
        <View style={[s.abs, { top: top - 3, left: cx - chest * 0.3 + 1, width: chest * 0.6 - 2, height: 1.2, backgroundColor: P.cheese, opacity: 0.8 }]} />
        <View style={[s.abs, { top: top - 1, left: cx - 4, width: 8, height: 5, borderWidth: 1, borderColor: P.denim, borderBottomLeftRadius: 2, borderBottomRightRadius: 2 }]} />
        {[shoulderL, shoulderR].map((x, i) => <View key={i} style={[s.abs, { top: top - 6, left: x - 3, width: 6, height: 8, backgroundColor: P.denim, borderRadius: 1 }]} />)}
        {[shoulderL, shoulderR].map((x, i) => <View key={`b${i}`} style={[s.abs, { top: top, left: x - 2.2, width: 4.4, height: 4.4, borderRadius: 2.2, backgroundColor: P.gold, borderWidth: 0.6, borderColor: P.ink }]} />)}
        <View style={[s.abs, { top: top + 6, left: 0, width: W, height: 1, backgroundColor: P.cheese, opacity: 0.6 }]} />
        <View style={[s.abs, { top: bellyY - 2, left: cx + hips * 0.1, width: hips * 0.3, height: 9, borderWidth: 1, borderColor: P.denim, borderBottomLeftRadius: 5, borderBottomRightRadius: 5 }]} />
      </>}
      {outfit === "outfit_pajamas" && <>
        {/* flannel stripes, piped collar, two buttons, sleepy moon badge */}
        {[0, 1, 2, 3].map(i => <View key={i} style={[s.abs, { top: top + 3 + i * 6.5, left: 0, width: W, height: 2.6, backgroundColor: P.white, opacity: 0.55 }]} />)}
        <View style={[s.abs, { top: top - 3, left: cx - neck.w / 2 - 3, width: neck.w + 6, height: 7, borderRadius: 7, borderWidth: 1.4, borderColor: P.white, opacity: 0.9 }]} />
        {[0, 1].map(i => <View key={`pb${i}`} style={[s.abs, { top: top + 8 + i * 7, left: cx - 1.3, width: 2.6, height: 2.6, borderRadius: 2, backgroundColor: P.ink, opacity: 0.6 }]} />)}
        <View style={[s.abs, { top: bellyY - 3, left: cx + hips * 0.2 }]}><Icon name="moon" size={8} color={P.cheese} /></View>
      </>}
      {outfit === "outfit_astronaut" && <>
        {/* suit: utility belt, chest control panel, mission patch, hose */}
        <View style={[s.abs, { top: waistY - 1, left: 0, width: W, height: 5, backgroundColor: P.silver }]} />
        <View style={[s.abs, { top: waistY, left: cx - 3, width: 6, height: 3, borderRadius: 1, backgroundColor: P.ink, opacity: 0.6 }]} />
        <View style={[s.abs, { top: bellyY - 7, left: cx - 10, width: 20, height: 10, borderRadius: 3, backgroundColor: P.ink, flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 3 }]}>
          <View style={{ width: 4, height: 4, borderRadius: 2, backgroundColor: P.coral }} /><View style={{ width: 4, height: 4, borderRadius: 2, backgroundColor: P.mint }} /><View style={{ width: 3, height: 4, borderRadius: 1, backgroundColor: P.cheese }} />
        </View>
        <View style={[s.abs, { top: top + 3, left: shoulderL - 1, width: 7, height: 7, borderRadius: 4, backgroundColor: P.coral, borderWidth: 1, borderColor: P.silver }]} />
        <View style={[s.abs, { top: top + 2, left: shoulderR - 4, width: 3, height: 12, borderRadius: 2, backgroundColor: P.silver, borderWidth: 0.6, borderColor: P.slate }]} />
      </>}
      {outfit === "outfit_superhero" && <>
        {/* suit: gold belt with buckle, chest emblem with shadow, shoulder trim */}
        <View style={[s.abs, { top: waistY + 1, left: 0, width: W, height: 4.5, backgroundColor: P.cheese }]} />
        <View style={[s.abs, { top: waistY, left: cx - 3.5, width: 7, height: 6.5, borderRadius: 2, backgroundColor: P.gold, borderWidth: 0.8, borderColor: P.ink }]} />
        <View style={[s.abs, { top: top + 7, left: cx - 7, width: 15, height: 15, borderRadius: 5, backgroundColor: P.ink, opacity: 0.25 }]} />
        <View style={[s.abs, { top: top + 6, left: cx - 7.5, width: 15, height: 15, borderRadius: 5, backgroundColor: P.coral, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: P.cheese }]}><Icon name="flash" size={10} color={P.cheese} /></View>
        {[shoulderL, shoulderR].map((x, i) => <View key={i} style={[s.abs, { top: top + 1, left: x - 5, width: 10, height: 3, borderRadius: 2, backgroundColor: P.cheese, opacity: 0.9 }]} />)}
      </>}
      {outfit === "outfit_varsity" && <>
        {/* letterman: cream placket + snaps, striped ribbed hem, chenille "N" patch */}
        <View style={[s.abs, { top, left: cx - 3, width: 6, height: H - top, backgroundColor: P.cream }]} />
        {[0, 1, 2].map(i => <View key={i} style={[s.abs, { top: top + 4 + i * 6, left: cx - 1.2, width: 2.4, height: 2.4, borderRadius: 2, backgroundColor: P.silver }]} />)}
        <View style={[s.abs, { top: H - 7, left: 0, width: W, height: 2, backgroundColor: P.cream, opacity: 0.9 }]} /><View style={[s.abs, { top: H - 3.5, left: 0, width: W, height: 1.5, backgroundColor: P.cream, opacity: 0.9 }]} />
        <View style={[s.abs, { top: top + 5, left: cx - chest * 0.36, width: 10, height: 10, borderRadius: 2, backgroundColor: P.gold, alignItems: "center", justifyContent: "center" }]}><Text style={{ fontSize: 7, fontWeight: "900", color: P.navy }}>N</Text></View>
      </>}
      {outfit === "outfit_tuxedo" && <>
        {/* satin lapels, white dress shirt, black bow tie, studs */}
        <View style={[s.abs, { top: top - 1, left: cx - 5, width: 10, height: Math.max(14, waistY - top), backgroundColor: P.white }]} />
        {[-1, 1].map(dir => <View key={dir} style={[s.abs, { top: top - 2, left: cx + (dir < 0 ? -neck.w / 2 - 3 : neck.w / 2 - 5), width: 8, height: 15, backgroundColor: P.slate, opacity: 0.55, transform: [{ rotate: `${dir * 26}deg` }], borderRadius: 2 }]} />)}
        {[0, 1].map(i => <View key={i} style={[s.abs, { top: top + 1, left: cx + (i ? 0.5 : -5.5), width: 5, height: 4, backgroundColor: P.ink, borderRadius: 1.5, transform: [{ rotate: i ? "8deg" : "-8deg" }] }]} />)}
        <View style={[s.abs, { top: top + 1.5, left: cx - 1.2, width: 2.4, height: 3, borderRadius: 1, backgroundColor: P.ink }]} />
        {[0, 1, 2].map(i => <View key={`st${i}`} style={[s.abs, { top: top + 7 + i * 4, left: cx - 1, width: 2, height: 2, borderRadius: 1, backgroundColor: P.ink }]} />)}
      </>}
      {outfit === "outfit_basketball" && <>
        {/* jersey: white side stripes, number 23 */}
        {[hipL - 5, hipR + 1].map((x, i) => <View key={i} style={[s.abs, { top, left: x, width: 4, height: H - top, backgroundColor: P.white, opacity: 0.85 }]} />)}
        <View style={[s.abs, { top: top + 9, left: cx - 10, width: 20, alignItems: "center" }]}><Text style={{ fontSize: 9, fontWeight: "900", color: P.white, letterSpacing: 0.5 }}>23</Text></View>
      </>}
      {outfit === "outfit_tracksuit" && <>
        {/* retro: double white side stripes, centre zip, ribbed collar */}
        {[hipL - 5, hipL - 1.5, hipR + 1.5, hipR + 5].map((x, i) => <View key={i} style={[s.abs, { top, left: x, width: 1.6, height: H - top, backgroundColor: P.white, opacity: 0.9 }]} />)}
        <View style={[s.abs, { top: top + 1, left: cx - 0.8, width: 1.6, height: H - top - 6, backgroundColor: P.silver }]} />
        <View style={[s.abs, { top: top + 3, left: cx - 1.5, width: 3, height: 3.5, borderRadius: 1, backgroundColor: P.silver }]} />
        <View style={[s.abs, { top: top - 3, left: cx - neck.w / 2 - 3, width: neck.w + 6, height: 7, borderRadius: 7, borderWidth: 1.6, borderColor: P.white, opacity: 0.9 }]} />
      </>}
      {outfit === "outfit_ninja" && <>
        {/* shinobi: crossed chest straps, red sash with trailing knot */}
        {[-1, 1].map(dir => <View key={dir} style={[s.abs, { top: top + 2, left: cx - chest * 0.32, width: chest * 0.64, height: 3, borderRadius: 1.5, backgroundColor: P.slate, opacity: 0.55, transform: [{ rotate: `${dir * 30}deg` }] }]} />)}
        <View style={[s.abs, { top: waistY, left: 0, width: W, height: 4.5, backgroundColor: P.red }]} />
        <View style={[s.abs, { top: waistY + 3, left: hipR - 4, width: 3, height: 9, borderRadius: 1.5, backgroundColor: P.red, transform: [{ rotate: "-14deg" }] }]} />
        <View style={[s.abs, { top: waistY - 1, left: cx - 3, width: 6, height: 6, borderRadius: 1.5, backgroundColor: P.red, borderWidth: 0.8, borderColor: P.ink }]} />
      </>}
      {outfit === "outfit_knight" && <>
        {/* plate armour: darker breastplate with rivets, red cross, leather belt */}
        <View style={[s.abs, { top: top + 2, left: cx - chest * 0.3, width: chest * 0.6, height: Math.max(12, waistY - top - 2), borderRadius: 5, backgroundColor: P.slate, opacity: 0.55 }]} />
        {[[-1, 0], [1, 0], [-1, 1], [1, 1]].map(([dx, dy], i) => <View key={i} style={[s.abs, { top: top + 4 + dy * 8, left: cx + dx * (chest * 0.24) - 1.2, width: 2.4, height: 2.4, borderRadius: 2, backgroundColor: P.ink, opacity: 0.5 }]} />)}
        <View style={[s.abs, { top: top + 5, left: cx - 1.5, width: 3, height: 10, backgroundColor: P.red }]} /><View style={[s.abs, { top: top + 8.5, left: cx - 5, width: 10, height: 3, backgroundColor: P.red }]} />
        <View style={[s.abs, { top: waistY + 1, left: 0, width: W, height: 4, backgroundColor: "#6B4F3A" }]} /><View style={[s.abs, { top: waistY, left: cx - 3, width: 6, height: 6, borderRadius: 1.5, backgroundColor: P.gold, borderWidth: 0.8, borderColor: P.ink }]} />
      </>}
      {outfit === "outfit_wizard" && <>
        {/* robe: gold rope belt, scattered stars, crescent moon */}
        <View style={[s.abs, { top: waistY + 1, left: 0, width: W, height: 3, backgroundColor: P.gold, borderStyle: "dashed", borderWidth: 0.8, borderColor: "#B8891B" }]} />
        {[[0.22, 4], [0.7, 9], [0.4, 14], [0.78, 20]].map(([fx, dy], i) => <View key={i} style={[s.abs, { top: top + Number(dy), left: hipL + hips * Number(fx) - 3 }]}><Icon name="star" size={i % 2 ? 5 : 7} color={P.cheese} /></View>)}
        <View style={[s.abs, { top: bellyY - 1, left: cx - 2 }]}><Icon name="moon" size={8} color={P.cheese} /></View>
      </>}
      {outfit === "outfit_dino" && <>
        {/* onesie: cream belly patch with scale marks, darker spine spikes on the shoulders */}
        <View style={[s.abs, { top: top + 4, left: cx - hips * 0.26, width: hips * 0.52, height: H - top - 7, borderRadius: hips * 0.26, backgroundColor: P.cream }]} />
        {[0, 1, 2].map(i => <View key={i} style={[s.abs, { top: top + 10 + i * 6, left: cx - hips * 0.16, width: hips * 0.32, height: 1.2, backgroundColor: "#4E9F5A", opacity: 0.35, borderRadius: 1 }]} />)}
        {[shoulderL - 1, shoulderR + 1].map((x, i) => <View key={`sp${i}`} style={[s.abs, { top: top - 7, left: x - 4, width: 0, height: 0, borderLeftWidth: 4, borderRightWidth: 4, borderBottomWidth: 8, borderLeftColor: "transparent", borderRightColor: "transparent", borderBottomColor: "#3E8E4A" }]} />)}
      </>}
      {outfit === "outfit_broccoli" && <>
        {/* floret bumps along the top edge, pale stalk band at the hem */}
        {[0.08, 0.3, 0.52, 0.74, 0.92].map((fx, i) => <View key={i} style={[s.abs, { top: top - 5 + (i % 2) * 2, left: fx * W - 6, width: 12, height: 12, borderRadius: 6, backgroundColor: i % 2 ? "#3F7F22" : "#5FB13A" }]} />)}
        {[0.2, 0.5, 0.8].map((fx, i) => <View key={`d${i}`} style={[s.abs, { top: bellyY - 4 + (i % 2) * 5, left: fx * W - 2.5, width: 5, height: 5, borderRadius: 3, backgroundColor: "#3F7F22", opacity: 0.6 }]} />)}
        <View style={[s.abs, { top: H - 9, left: 0, width: W, height: 9, backgroundColor: "#B9D98C", opacity: 0.9 }]} />
      </>}
      {outfit === "outfit_carbs" && <>
        {/* white tee with crew-neck rib and the slogan */}
        <View style={[s.abs, { top: top - neck.h / 2 - 1.5, left: cx - neck.w / 2 - 1.5, width: neck.w + 3, height: neck.h + 3, borderRadius: neck.h, borderWidth: 1.4, borderColor: P.silver }]} />
        <View style={[s.abs, { top: top + 9, left: 0, width: W, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 1.5 }]}>
          <Text style={{ fontSize: 5.5, fontWeight: "900", color: P.ink }}>I</Text><Icon name="heart" size={6} color={P.red} /><Text style={{ fontSize: 5.5, fontWeight: "900", color: P.ink }}>CARBS</Text>
        </View>
      </>}
      {outfit === "outfit_cheatday" && <>
        {/* yellow tee, two-line slogan, tiny pizza slice */}
        <View style={[s.abs, { top: top + 6, left: 0, width: W, alignItems: "center" }]}>
          <Text style={{ fontSize: 5.5, fontWeight: "900", color: P.ink, letterSpacing: 0.5 }}>CHEAT</Text><Text style={{ fontSize: 5.5, fontWeight: "900", color: P.ink, letterSpacing: 0.5, marginTop: -1 }}>DAY</Text>
        </View>
        <View style={[s.abs, { top: bellyY + 2, left: cx - 4 }]}><Icon name="pizza" size={8} color={P.orange} /></View>
      </>}
      {outfit === "outfit_pirate" && <>
        {/* linen shirt with lacing, striped sash, belt + buckle, skull mark */}
        {[0, 1, 2].map(i => <View key={i} style={[s.abs, { top: top + 3 + i * 3.5, left: cx - 3, width: 6, height: 1.2, backgroundColor: P.ink, opacity: 0.45, transform: [{ rotate: i % 2 ? "20deg" : "-20deg" }] }]} />)}
        <View style={[s.abs, { top: bellyY - 6, left: hipL - 3, width: hips + 6, height: 7, backgroundColor: P.red, transform: [{ rotate: "-22deg" }] }]} />
        <View style={[s.abs, { top: bellyY - 4.5, left: hipL - 3, width: hips + 6, height: 1.5, backgroundColor: P.white, opacity: 0.6, transform: [{ rotate: "-22deg" }] }]} />
        <View style={[s.abs, { top: waistY + 1, left: 0, width: W, height: 4, backgroundColor: P.ink }]} />
        <View style={[s.abs, { top: waistY, left: cx - 3, width: 6, height: 6, borderRadius: 1.5, backgroundColor: P.gold, borderWidth: 0.8, borderColor: P.ink }]} />
        <View style={[s.abs, { top: bellyY + 2, left: cx + hips * 0.22 }]}><Icon name="skull" size={9} color={P.ink} /></View>
      </>}
    </View>
  );
}

const s = StyleSheet.create({
  canvas: { position: "absolute", top: 0, left: 0, transformOrigin: "top left" },
  abs: { position: "absolute" },
});
