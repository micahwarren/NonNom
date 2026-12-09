// Nom's limbs: two stubby arms and two foot pads, drawn from rig anchors in the 64x60 design space (scaled by u).
// Arms spring between poses from nom-motion (rest / cheer / up / belly / hug / droop); the body's squash & stretch is
// applied by the parent, so limbs always stay attached. Sleeves take the outfit fabric so clothing "wears" onto the arms.
import React, { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import type { NomRig } from "./nom-rig";
import { ARM_ANGLE, ArmPose } from "./nom-motion";

const INK = "#2B2D42", WHITE = "#FFFFFF";
const SPRING = { damping: 13, stiffness: 150, mass: 0.9 };

type ArmsProps = { rig: NomRig; u: number; skin: string; pose: ArmPose; sleeve: string | null; animate: boolean };

export function NomArms({ rig, u, skin, pose, sleeve, animate }: ArmsProps) {
  const target = ARM_ANGLE[pose];
  const angle = useSharedValue(target.angle);
  const lift = useSharedValue(target.lift);
  useEffect(() => {
    if (animate) { angle.value = withSpring(target.angle, SPRING); lift.value = withSpring(target.lift, SPRING); }
    else { angle.value = target.angle; lift.value = target.lift; }
  }, [target.angle, target.lift, animate, angle, lift]);
  const left = useAnimatedStyle(() => ({ transform: [{ translateY: -lift.value * u }, { rotate: `${angle.value}deg` }] }));
  const right = useAnimatedStyle(() => ({ transform: [{ translateY: -lift.value * u }, { rotate: `${-angle.value}deg` }] }));
  const W = rig.armW * u, L = rig.armLen * u;
  const base = { width: W, height: L, borderRadius: W / 2, backgroundColor: skin, top: rig.armY * u, transformOrigin: "top center" as const };
  return (
    <>
      {[left, right].map((style, i) => (
        <Animated.View key={i} pointerEvents="none" style={[s.arm, base, i === 0 ? { left: -W * 0.42 } : { right: -W * 0.42 }, style]} testID={i === 0 ? "nom-arm-left" : "nom-arm-right"}>
          {sleeve && <View style={{ position: "absolute", top: 0, left: 0, right: 0, height: L * 0.46, borderTopLeftRadius: W / 2, borderTopRightRadius: W / 2, borderBottomLeftRadius: W * 0.25, borderBottomRightRadius: W * 0.25, backgroundColor: sleeve }} />}
          {sleeve && <View style={{ position: "absolute", top: L * 0.46 - 1.2 * u, left: 0, right: 0, height: 1.2 * u, backgroundColor: INK, opacity: 0.18 }} />}
          {/* soft shading toward the hand + a tiny highlight so the capsule reads as a round form */}
          <View style={{ position: "absolute", bottom: 0, left: 0, right: 0, height: L * 0.34, borderRadius: W / 2, backgroundColor: INK, opacity: 0.08 }} />
          <View style={{ position: "absolute", top: L * 0.14, left: W * 0.22, width: W * 0.26, height: L * 0.22, borderRadius: W, backgroundColor: WHITE, opacity: 0.28 }} />
        </Animated.View>
      ))}
    </>
  );
}

export function NomFeet({ rig, u, skin }: { rig: NomRig; u: number; skin: string }) {
  const w = rig.footW * 0.72 * u, h = rig.footH * u;
  return (
    <>
      {[rig.footL + 1, rig.width - rig.footL - 1 - rig.footW * 0.72].map((x, i) => (
        <View key={i} pointerEvents="none" testID={i === 0 ? "nom-foot-left" : "nom-foot-right"} style={[s.foot, { left: x * u, top: rig.footY * u, width: w, height: h, borderRadius: h, backgroundColor: skin }]}>
          <View style={{ position: "absolute", bottom: 0, left: 0, right: 0, height: h * 0.45, borderRadius: h, backgroundColor: INK, opacity: 0.1 }} />
          <View style={{ position: "absolute", top: h * 0.18, left: w * 0.18, width: w * 0.3, height: h * 0.28, borderRadius: h, backgroundColor: WHITE, opacity: 0.3 }} />
        </View>
      ))}
    </>
  );
}

const s = StyleSheet.create({
  arm: { position: "absolute", overflow: "hidden", shadowColor: INK, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.08, shadowRadius: 3 },
  foot: { position: "absolute", overflow: "hidden" },
});
