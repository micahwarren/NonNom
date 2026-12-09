// Premium wardrobe drop (Oct 2026): hats, glasses, accessories, shoes and the new "effects" slot (auras / particles).
// Same 64x60 unit design space as buddy-extras.tsx, scaled by `u`; art anchored with `right:`/`w` follows the body width so
// every piece fits Classic, Marshmallow, Jelly Bean, Dumpling, Cloud Puff and Droplet in all body states.
import React, { useEffect } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated, { Easing, cancelAnimation, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withSequence, withTiming } from "react-native-reanimated";
import { Icon } from "./ui";
import type { NomRig } from "./nom-rig";

// Fixed illustration palette: identical in light and dark mode on purpose.
const P = { ink: "#2B2D42", white: "#FFFFFF", cheese: "#FFD166", gold: "#E5B62E", coral: "#FF7369", blue: "#507DC4", navy: "#3A4A6B", mint: "#8FE3C6", purple: "#7B5CD6", orange: "#FF9F43", silver: "#D7DFED", slate: "#8D99AE", red: "#E63946", wine: "#8B1E3F", pink: "#FF6FAE", teal: "#2EC4B6", olive: "#8A9A5B", brown: "#8B5A2B", tan: "#D9A066", ice: "#BFE3FF", cream: "#FFF4E6", green: "#6BCB77" };

function Art({ u, w = 64, children }: { u: number; w?: number; children: React.ReactNode }) {
  return <View pointerEvents="none" style={[s.canvas, { width: w, transform: [{ scale: u }] }]}>{children}</View>;
}
const Tri = ({ w, h, color, style }: { w: number; h: number; color: string; style?: object }) => (
  <View style={[{ width: 0, height: 0, borderLeftWidth: w / 2, borderRightWidth: w / 2, borderBottomWidth: h, borderLeftColor: "transparent", borderRightColor: "transparent", borderBottomColor: color }, style]} />
);

export const PREMIUM_HAT_IDS = ["hat_wizard", "hat_grad", "hat_viking", "hat_propeller", "hat_halo", "hat_cat", "hat_bucket"];
export function PremiumHat({ id, u }: { id: string; u: number }) {
  switch (id) {
    case "hat_wizard": return <Art u={u}>
      <Tri w={34} h={34} color={P.purple} style={[s.abs, { top: -32, left: 15, transform: [{ rotate: "-6deg" }] }]} />
      <View style={[s.abs, { top: -17, left: 27 }]}><Icon name="star" size={8} color={P.cheese} /></View>
      <View style={[s.abs, { top: -2, left: 2, width: 60, height: 8, borderRadius: 5, backgroundColor: P.purple, borderBottomWidth: 2, borderColor: "#5A3EB0" }]} />
      <View style={[s.abs, { top: -4, left: 20, width: 24, height: 4, borderRadius: 2, backgroundColor: P.gold }]} />
    </Art>;
    case "hat_grad": return <Art u={u}>
      <View style={[s.abs, { top: -5, left: 12, width: 40, height: 12, borderTopLeftRadius: 6, borderTopRightRadius: 6, backgroundColor: P.ink }]} />
      <View style={[s.abs, { top: -13, left: 4, width: 56, height: 10, borderRadius: 2, backgroundColor: P.ink, transform: [{ rotate: "-4deg" }] }]} />
      <View style={[s.abs, { top: -14, left: 30, width: 4, height: 4, borderRadius: 2, backgroundColor: P.gold }]} />
      <View style={[s.abs, { top: -12, left: 50, width: 2, height: 16, backgroundColor: P.gold, transform: [{ rotate: "-8deg" }] }]} />
      <View style={[s.abs, { top: 2, left: 50, width: 6, height: 7, borderRadius: 3, backgroundColor: P.gold }]} />
    </Art>;
    case "hat_viking": return <Art u={u}>
      {[false, true].map(r => <View key={String(r)} style={[s.abs, { top: -22, [r ? "right" : "left"]: -1, width: 10, height: 20, backgroundColor: P.cream, borderTopLeftRadius: r ? 2 : 10, borderTopRightRadius: r ? 10 : 2, borderBottomLeftRadius: 5, borderBottomRightRadius: 5, borderWidth: 1, borderColor: P.tan, transform: [{ rotate: r ? "22deg" : "-22deg" }] }]} />)}
      <View style={[s.abs, { top: -14, left: 9, width: 46, height: 20, borderTopLeftRadius: 23, borderTopRightRadius: 23, backgroundColor: P.silver }]} />
      <View style={[s.abs, { top: 1, left: 7, width: 50, height: 5, borderRadius: 2, backgroundColor: P.slate }]} />
      <View style={[s.abs, { top: -14, left: 31, width: 2, height: 16, backgroundColor: P.slate, opacity: 0.6 }]} />
      <View style={[s.abs, { top: -3, left: 29, width: 6, height: 6, borderRadius: 3, backgroundColor: P.gold }]} />
    </Art>;
    case "hat_propeller": return <Art u={u}>
      <View style={[s.abs, { top: -12, left: 9, width: 46, height: 22, borderTopLeftRadius: 23, borderTopRightRadius: 23, backgroundColor: P.coral, overflow: "hidden" }]}>
        <View style={{ position: "absolute", left: 12, top: 0, width: 11, height: 22, backgroundColor: P.cheese }} /><View style={{ position: "absolute", left: 32, top: 0, width: 11, height: 22, backgroundColor: P.blue }} />
      </View>
      <View style={[s.abs, { top: -19, left: 31, width: 2, height: 8, backgroundColor: P.ink }]} />
      <View style={[s.abs, { top: -23, left: 17, width: 30, height: 4, borderRadius: 2, backgroundColor: P.mint, transform: [{ rotate: "-8deg" }] }]} />
      <View style={[s.abs, { top: -23, left: 30, width: 4, height: 4, borderRadius: 2, backgroundColor: P.ink }]} />
    </Art>;
    case "hat_halo": return <Art u={u}>
      <View style={[s.abs, { top: -18, left: 12, width: 40, height: 13, borderRadius: 7, backgroundColor: P.cheese, opacity: 0.35 }]} />
      <View style={[s.abs, { top: -16, left: 15, width: 34, height: 9, borderRadius: 5, borderWidth: 3, borderColor: P.gold }]} />
    </Art>;
    case "hat_cat": return <Art u={u}>
      {[false, true].map(r => <View key={String(r)} style={[s.abs, { top: -3, [r ? "right" : "left"]: 7, transform: [{ rotate: r ? "14deg" : "-14deg" }] }]}>
        <Tri w={18} h={16} color={P.ink} /><Tri w={9} h={9} color={P.pink} style={{ position: "absolute", top: 6, left: 4.5 }} />
      </View>)}
    </Art>;
    case "hat_bucket": return <Art u={u}>
      <View style={[s.abs, { top: -14, left: 11, width: 42, height: 17, borderTopLeftRadius: 12, borderTopRightRadius: 12, borderBottomLeftRadius: 3, borderBottomRightRadius: 3, backgroundColor: P.olive }]} />
      <View style={[s.abs, { top: -2, left: 2, width: 60, height: 7, borderRadius: 4, backgroundColor: "#6F7D47" }]} />
      <View style={[s.abs, { top: -6, left: 12, width: 40, height: 1.2, backgroundColor: P.ink, opacity: 0.25 }]} />
      <View style={[s.abs, { top: 1, left: 6, width: 52, height: 1, backgroundColor: P.white, opacity: 0.35 }]} />
    </Art>;
    default: return null;
  }
}

export const PREMIUM_GLASSES_IDS = ["glasses_heart", "glasses_aviator", "glasses_monocle"];
/** Rendered inside the same centred row as the built-in glasses (top = eye line). */
export function PremiumGlasses({ id, u }: { id: string; u: number }) {
  if (id === "glasses_heart") return <View style={{ flexDirection: "row", alignItems: "center", gap: 1 * u }}>
    {[0, 1].map(i => <Icon key={i} name="heart" size={17 * u} color={P.pink} />)}
  </View>;
  if (id === "glasses_aviator") return <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 3 * u }}>
    <View style={{ position: "absolute", top: 1 * u, left: 0, width: 35 * u, height: 2 * u, backgroundColor: P.gold }} />
    {[0, 1].map(i => <View key={i} style={{ width: 16 * u, height: 14 * u, borderTopLeftRadius: 4 * u, borderTopRightRadius: 4 * u, borderBottomLeftRadius: 9 * u, borderBottomRightRadius: 9 * u, borderWidth: 1.6 * u, borderColor: P.gold, backgroundColor: "#2B2D42CC" }} />)}
  </View>;
  if (id === "glasses_monocle") return <View style={{ flexDirection: "row", alignItems: "center" }}>
    <View style={{ width: 24 * u, height: 14 * u }} />
    <View style={{ width: 16 * u, height: 16 * u, borderRadius: 8 * u, borderWidth: 2 * u, borderColor: P.gold, backgroundColor: "#FFFFFF22" }}>
      <View style={{ position: "absolute", top: 2 * u, left: 3 * u, width: 5 * u, height: 2 * u, borderRadius: 1 * u, backgroundColor: P.white, opacity: 0.6 }} />
      <View style={{ position: "absolute", top: 12 * u, left: 10 * u, width: 1.4 * u, height: 16 * u, backgroundColor: P.gold, transform: [{ rotate: "-14deg" }] }} />
    </View>
  </View>;
  return null;
}

export const PREMIUM_ACC_IDS = ["acc_chain", "acc_cape", "acc_fanny", "acc_clown", "acc_shaker", "acc_devil_wings"];
export function PremiumAccessory({ id, u, w = 64, behind = false, rig }: { id: string; u: number; w?: number; behind?: boolean; rig?: NomRig }) {
  // Waist band limits: the silhouette is narrower at the hips than the bounding box, so belts stop at the body edge.
  const beltL = rig ? rig.hipL - 4 : 5, beltR = rig ? rig.hipR + 4 : w - 5, beltY = rig ? rig.waistY - 3 : 46;
  if (behind) {
    if (id === "acc_cape") return <Art u={u} w={w}>
      <View style={[s.abs, { top: 22, left: -7, width: w + 14, height: 42, backgroundColor: P.red, borderBottomLeftRadius: 8, borderBottomRightRadius: 8, borderTopLeftRadius: 4, borderTopRightRadius: 4 }]} />
      <View style={[s.abs, { top: 26, left: -4, width: w + 8, height: 36, backgroundColor: "#C62E3B", borderBottomLeftRadius: 6, borderBottomRightRadius: 6 }]} />
    </Art>;
    if (id === "acc_devil_wings") return <Art u={u} w={w}>
      {[false, true].map(r => <View key={String(r)} style={[s.abs, { top: 22, [r ? "right" : "left"]: -17, width: 26, height: 24, backgroundColor: P.wine, borderRadius: 13, [r ? "borderTopRightRadius" : "borderTopLeftRadius"]: 0, [r ? "borderBottomLeftRadius" : "borderBottomRightRadius"]: 2, borderBottomWidth: 3, borderColor: "#5E1230", transform: [{ rotate: r ? "-24deg" : "24deg" }] }]}>
        <Tri w={7} h={7} color={P.wine} style={{ position: "absolute", bottom: -8, left: r ? 4 : 14 }} />
      </View>)}
    </Art>;
    return null;
  }
  switch (id) {
    case "acc_chain": return <Art u={u} w={w}>
      <View style={[s.abs, { top: 36, left: w / 2 - 19, width: 38, height: 16, borderBottomLeftRadius: 19, borderBottomRightRadius: 19, borderWidth: 4.5, borderTopWidth: 0, borderColor: P.gold, borderStyle: "dotted" }]} />
      <View style={[s.abs, { top: 36, left: w / 2 - 17, width: 34, height: 14, borderBottomLeftRadius: 17, borderBottomRightRadius: 17, borderWidth: 1.2, borderTopWidth: 0, borderColor: "#B8891B", opacity: 0.7 }]} />
      <View style={[s.abs, { top: 48, left: w / 2 - 6.5, width: 13, height: 13, borderRadius: 6.5, backgroundColor: P.gold, borderWidth: 1.2, borderColor: "#B8891B", alignItems: "center", justifyContent: "center" }]}><Text style={{ fontSize: 7, fontWeight: "900", color: "#8A6612" }}>N</Text></View>
    </Art>;
    case "acc_fanny": return <Art u={u} w={w}>
      <View style={[s.abs, { top: beltY, left: beltL, width: beltR - beltL, height: 3, backgroundColor: P.ink, borderRadius: 1.5 }]} />
      <View style={[s.abs, { top: beltY - 3, left: w / 2 - 10, width: 20, height: 12, borderRadius: 5, backgroundColor: P.teal, borderWidth: 1, borderColor: "#1F8F84" }]}>
        <View style={{ position: "absolute", top: 4, left: 3, width: 14, height: 1.4, backgroundColor: P.ink, opacity: 0.5 }} /><View style={{ position: "absolute", top: 2.5, left: 12, width: 3, height: 4, borderRadius: 1, backgroundColor: P.gold }} />
      </View>
    </Art>;
    case "acc_clown": return <Art u={u} w={w}>
      <View style={[s.abs, { top: 27, left: w / 2 - 5, width: 10, height: 10, borderRadius: 5, backgroundColor: P.red, borderWidth: 0.8, borderColor: "#B3202C" }]}><View style={{ position: "absolute", top: 1.5, left: 2, width: 4, height: 2.5, borderRadius: 2, backgroundColor: P.white, opacity: 0.55 }} /></View>
    </Art>;
    case "acc_shaker": return <Art u={u} w={w}>
      <View style={[s.abs, { top: 34, left: -12, width: 12, height: 19, borderRadius: 3, backgroundColor: P.blue, borderWidth: 1, borderColor: P.navy, transform: [{ rotate: "-8deg" }], overflow: "hidden" }]}>
        <View style={{ position: "absolute", top: 0, left: 0, width: 12, height: 5, backgroundColor: P.ink }} /><View style={{ position: "absolute", top: 8, left: 2, width: 8, height: 7, borderRadius: 2, backgroundColor: P.white, opacity: 0.85 }} />
        <View style={{ position: "absolute", top: 9, left: 3.5, width: 5, height: 1.5, backgroundColor: P.blue }} /><View style={{ position: "absolute", top: 11.5, left: 3.5, width: 5, height: 1.5, backgroundColor: P.blue }} />
      </View>
      <View style={[s.abs, { top: 31, left: -8, width: 5, height: 4, borderRadius: 1.5, backgroundColor: P.coral, transform: [{ rotate: "-8deg" }] }]} />
    </Art>;
    default: return null;
  }
}

export const PREMIUM_SHOE_IDS = ["shoes_hightops", "shoes_slides", "shoes_cowboy", "shoes_gold", "shoes_flame"];
export function PremiumShoes({ id, u, w = 64 }: { id: string; u: number; w?: number }) {
  return <Art u={u} w={w}>{[0, 1].map(i => <View key={i} style={[s.abs, { top: 55, width: 24, height: 17, [i === 0 ? "left" : "right"]: 4 }]}>
    {id === "shoes_hightops" && <View style={[s.shoeBase, { top: -4, height: 18, backgroundColor: P.blue, borderTopLeftRadius: 5, borderTopRightRadius: 5 }]}>
      <View style={{ position: "absolute", bottom: 3, right: 0, width: 10, height: 7, borderTopLeftRadius: 6, borderBottomRightRadius: 4, backgroundColor: P.white, opacity: 0.9 }} />
      {[0, 1, 2].map(k => <View key={k} style={{ position: "absolute", top: 2 + k * 3.2, left: 7, width: 7, height: 1.6, borderRadius: 1, backgroundColor: P.white }} />)}
      <View style={s.sole} />
    </View>}
    {id === "shoes_slides" && <View style={[s.shoeBase, { top: 5, height: 9, backgroundColor: P.ink, borderRadius: 4 }]}>
      <View style={{ position: "absolute", top: -4, left: 3, width: 18, height: 7, borderRadius: 3, backgroundColor: P.blue }} /><View style={{ position: "absolute", top: -2, left: 7, width: 10, height: 1.5, backgroundColor: P.white, opacity: 0.8 }} />
    </View>}
    {id === "shoes_cowboy" && <View style={[s.shoeBase, { top: -3, height: 17, backgroundColor: P.brown, borderTopLeftRadius: 4, borderTopRightRadius: 4, borderBottomRightRadius: 3, borderBottomLeftRadius: 3 }]}>
      <View style={{ position: "absolute", top: 0, left: 0, width: 24, height: 4, backgroundColor: P.tan, borderTopLeftRadius: 4, borderTopRightRadius: 4 }} />
      <View style={{ position: "absolute", top: 6, left: 9, width: 6, height: 5, borderWidth: 1, borderColor: P.tan, borderTopWidth: 0, borderBottomLeftRadius: 3, borderBottomRightRadius: 3 }} />
      <View style={[s.sole, { backgroundColor: "#5A3A1B" }]} />
    </View>}
    {id === "shoes_gold" && <View style={[s.shoeBase, { backgroundColor: P.gold, borderTopLeftRadius: 8, borderTopRightRadius: 5, borderBottomLeftRadius: 4, borderBottomRightRadius: 4 }]}>
      <View style={{ position: "absolute", top: 3, left: 9, width: 7, height: 1.6, borderRadius: 1, backgroundColor: P.white }} /><View style={{ position: "absolute", top: 6, left: 9, width: 7, height: 1.6, borderRadius: 1, backgroundColor: P.white }} />
      <View style={{ position: "absolute", top: 1, left: 1 }}><Icon name="sparkles" size={6} color={P.white} /></View>
      <View style={s.sole} />
    </View>}
    {id === "shoes_flame" && <View style={[s.shoeBase, { backgroundColor: P.ink, borderTopLeftRadius: 8, borderTopRightRadius: 5, borderBottomLeftRadius: 4, borderBottomRightRadius: 4 }]}>
      <View style={{ position: "absolute", top: -6, left: i === 0 ? 11 : 1 }}><Icon name="flame" size={11} color={P.orange} /></View>
      <View style={{ position: "absolute", top: -3, left: i === 0 ? 14 : 4 }}><Icon name="flame" size={7} color={P.cheese} /></View>
      <View style={{ position: "absolute", top: 4, left: 9, width: 7, height: 1.6, borderRadius: 1, backgroundColor: P.orange }} /><View style={{ position: "absolute", top: 7, left: 9, width: 7, height: 1.6, borderRadius: 1, backgroundColor: P.orange }} />
      <View style={[s.sole, { backgroundColor: P.orange }]} />
    </View>}
  </View>)}</Art>;
}

/** Effects live in the 100x100 outer canvas (behind the body), centred on Nom. Particles orbit slowly (each one
 *  counter-rotated so hearts/flames stay upright) and glows breathe; everything is static when `animate` is false or the
 *  OS asks for reduced motion. All motion runs on the UI thread via Reanimated. */
const EFFECT_RING = 42;
const MOTION: Record<string, { spin: number; pulse: number; amp: number; bob?: number }> = {
  effect_fire: { spin: 0, pulse: 900, amp: 0.1 },          // flicker, no orbit
  effect_electric: { spin: 9000, pulse: 450, amp: 0.12 },  // fast blink + orbit
  effect_rainbow: { spin: 0, pulse: 2600, amp: 0.05 },
  effect_frost: { spin: 16000, pulse: 2400, amp: 0.06 },
  effect_hearts: { spin: 18000, pulse: 1600, amp: 0.08, bob: 3 },
  effect_stars: { spin: 12000, pulse: 2000, amp: 0.06 },
  effect_bubbles: { spin: 20000, pulse: 1800, amp: 0.08, bob: 4 },
  effect_gold: { spin: 14000, pulse: 2200, amp: 0.08 },
};
export function NomEffect({ id, u, bodyHeight = 60, animate = true }: { id: string; u: number; bodyHeight?: number; animate?: boolean }) {
  const reduce = useReducedMotion();
  const m = MOTION[id] ?? { spin: 0, pulse: 2000, amp: 0 };
  const live = animate && !reduce && !!MOTION[id];
  const spin = useSharedValue(0), pulse = useSharedValue(0);
  useEffect(() => {
    cancelAnimation(spin); cancelAnimation(pulse); spin.value = 0; pulse.value = 0;
    if (!live) return;
    if (m.spin > 0) spin.value = withRepeat(withTiming(360, { duration: m.spin, easing: Easing.linear }), -1, false);
    pulse.value = withRepeat(withSequence(withTiming(1, { duration: m.pulse, easing: Easing.inOut(Easing.sin) }), withTiming(0, { duration: m.pulse, easing: Easing.inOut(Easing.sin) })), -1, false);
    return () => { cancelAnimation(spin); cancelAnimation(pulse); };
  }, [live, m.spin, m.pulse, spin, pulse]);
  const orbitStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${spin.value}deg` }, { translateY: (m.bob ?? 0) * (pulse.value - 0.5) }] }));
  const counterStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${-spin.value}deg` }] }));
  const glowStyle = useAnimatedStyle(() => ({ opacity: 1 - m.amp * 1.5 + pulse.value * m.amp * 1.5, transform: [{ scale: 1 - m.amp + pulse.value * m.amp * 2 }] }));
  if (!id || id === "effect_none") return null;
  const cx = 50, cy = (100 - bodyHeight - 8) / 2 + 8 + bodyHeight / 2;
  const ring = (n: number, phase = 0, r = EFFECT_RING) => Array.from({ length: n }, (_, i) => { const a = (i / n) * Math.PI * 2 + phase; return { left: cx + Math.cos(a) * r, top: cy + Math.sin(a) * r }; });
  const glow = (color: string, opacity: number, size = 84) => <View style={[s.abs, { left: cx - size / 2, top: cy - size / 2, width: size, height: size, borderRadius: size / 2, backgroundColor: color, opacity }]} />;
  const icons = (name: any, color: string, pts: { left: number; top: number }[], size = 10, alt?: string) => pts.map((p, i) => <Animated.View key={i} style={[s.abs, { left: p.left - size / 2, top: p.top - size / 2 }, counterStyle]}><Icon name={name} size={size + (i % 2) * 3} color={alt && i % 2 ? alt : color} /></Animated.View>);
  // The orbit layer is a full-canvas view spinning about Nom's centre (transformOrigin at cx,cy).
  const orbitLayer = (children: React.ReactNode) => <Animated.View style={[s.abs, { left: 0, top: 0, width: 100, height: 100, transformOrigin: `${cx}% ${cy}%` }, orbitStyle]}>{children}</Animated.View>;
  const glowLayer = (children: React.ReactNode) => <Animated.View style={[s.abs, { left: 0, top: 0, width: 100, height: 100, transformOrigin: `${cx}% ${cy}%` }, glowStyle]}>{children}</Animated.View>;
  return <View pointerEvents="none" style={[s.canvas, { width: 100, height: 100, transform: [{ scale: u }] }]} testID={`nom-effect-${id}`}>
    {id === "effect_fire" && <>{glowLayer(<>{glow(P.orange, 0.2)}{glow(P.cheese, 0.18, 70)}</>)}{glowLayer(icons("flame", P.orange, ring(7, Math.PI / 2, 40).filter(p => p.top > cy - 6), 12, P.cheese))}</>}
    {id === "effect_electric" && <>{glowLayer(glow(P.cheese, 0.2))}{orbitLayer(glowLayer(icons("flash", P.cheese, ring(6, 0.3), 11, P.white)))}</>}
    {id === "effect_rainbow" && glowLayer([[P.red, 0], [P.orange, 4], [P.cheese, 8], [P.mint, 12], [P.blue, 16], [P.purple, 20]].map(([c, inset]) => <View key={String(c)} style={[s.abs, { left: cx - 48 + Number(inset), top: cy - 48 + Number(inset), width: 96 - Number(inset) * 2, height: 96 - Number(inset) * 2, borderRadius: 48, borderWidth: 4, borderColor: String(c), opacity: 0.55 }]} />))}
    {id === "effect_frost" && <>{glowLayer(glow(P.ice, 0.35))}{orbitLayer(icons("snow", "#7CC6FF", ring(6, 0.5), 10, P.white))}</>}
    {id === "effect_hearts" && <>{glowLayer(glow(P.pink, 0.12))}{orbitLayer(icons("heart", P.pink, ring(5, -Math.PI / 2, 44), 10, P.coral))}</>}
    {id === "effect_stars" && orbitLayer(<>
      <View style={[s.abs, { left: cx - EFFECT_RING, top: cy - EFFECT_RING, width: EFFECT_RING * 2, height: EFFECT_RING * 2, borderRadius: EFFECT_RING, borderWidth: 1.5, borderColor: P.gold, borderStyle: "dashed", opacity: 0.6 }]} />
      {icons("star", P.cheese, ring(6, 0.2), 9, P.gold)}
    </>)}
    {id === "effect_bubbles" && orbitLayer(ring(8, 0.4, 44).map((p, i) => { const d = 8 + (i % 3) * 4; return <View key={i} style={[s.abs, { left: p.left - d / 2, top: p.top - d / 2 - (i % 2) * 5, width: d, height: d, borderRadius: d / 2, borderWidth: 1.5, borderColor: "#7CC6FF", backgroundColor: "#7CC6FF22" }]}><View style={{ position: "absolute", top: d * 0.18, left: d * 0.22, width: d * 0.28, height: d * 0.18, borderRadius: d, backgroundColor: P.white, opacity: 0.8 }} /></View>; }))}
    {id === "effect_gold" && <>{glowLayer(<>{glow(P.gold, 0.22, 90)}{glow(P.cheese, 0.25, 70)}</>)}{orbitLayer(icons("sparkles", P.gold, ring(4, 0.6, 44), 11, P.cheese))}</>}
  </View>;
}

const s = StyleSheet.create({
  canvas: { position: "absolute", top: 0, left: 0, width: 64, height: 60, transformOrigin: "top left" },
  abs: { position: "absolute" },
  shoeBase: { position: "absolute", left: 0, top: 0, width: 24, height: 14, shadowColor: "#2B2D42", shadowOpacity: 0.18, shadowRadius: 2, shadowOffset: { width: 0, height: 1.5 } },
  sole: { position: "absolute", bottom: 0, left: 0, width: 24, height: 3, borderRadius: 2, backgroundColor: "#FFFFFF" },
});
