use crate::Result;
use openxr as xr;

pub struct Input {
    set: xr::ActionSet,
    paths: [xr::Path; 2],
    spaces: [xr::Space; 2],
    fire: xr::Action<bool>,
    trackers: [Option<xr::HandTracker>; 2],
    pinched: [bool; 2],
}
type Session = xr::Session<xr::Vulkan>;
impl Input {
    pub fn new(instance: &xr::Instance, session: &Session, hands: bool) -> Result<Self> {
        let set = instance.create_action_set("interaction", "XR interaction", 0)?;
        let paths = [
            instance.string_to_path("/user/hand/left")?,
            instance.string_to_path("/user/hand/right")?,
        ];
        let aim = set.create_action::<xr::Posef>("aim", "Aim", &paths)?;
        let fire = set.create_action::<bool>("fire", "Fire", &paths)?;
        for (profile, button) in [
            ("khr/simple_controller", "select/click"),
            ("bytedance/pico4_controller", "trigger/value"),
            ("oculus/touch_controller", "trigger/value"),
        ] {
            let mut bindings = Vec::new();
            for side in ["left", "right"] {
                let path = |suffix: &str| {
                    instance.string_to_path(&format!("/user/hand/{side}/input/{suffix}"))
                };
                bindings.push(xr::Binding::new(&aim, path("aim/pose")?));
                bindings.push(xr::Binding::new(&fire, path(button)?));
            }
            let profile_path =
                instance.string_to_path(&format!("/interaction_profiles/{profile}"))?;
            if let Err(e) = instance.suggest_interaction_profile_bindings(profile_path, &bindings) {
                crate::log(&format!("Skipping {profile}: {e}"));
            }
        }
        session.attach_action_sets(&[&set])?;
        let make = |p| aim.create_space(session.clone(), p, xr::Posef::IDENTITY);
        let spaces = [make(paths[0])?, make(paths[1])?];
        let trackers = [xr::Hand::LEFT, xr::Hand::RIGHT].map(|h| {
            if hands {
                session.create_hand_tracker(h).ok()
            } else {
                None
            }
        });
        Ok(Self {
            set,
            paths,
            spaces,
            fire,
            trackers,
            pinched: [false; 2],
        })
    }
    pub fn sample(
        &mut self,
        session: &Session,
        base: &xr::Space,
        time: xr::Time,
    ) -> [Option<[f32; 7]>; 2] {
        if session.sync_actions(&[(&self.set).into()]).is_err() {
            return [None; 2];
        }
        std::array::from_fn(|i| {
            let pos = xr::SpaceLocationFlags::POSITION_VALID;
            if let Some(h) = &self.trackers[i] {
                if let Ok(Some(j)) = base.locate_hand_joints(h, time) {
                    // XR_EXT_hand_tracking indices: wrist 1, thumb tip 5, index proximal 7 and tip 10.
                    if [1, 5, 7, 10]
                        .iter()
                        .all(|&k: &usize| j[k].location_flags.contains(pos))
                    {
                        let p = j[7usize].pose.position;
                        let a = j[1usize].pose.position;
                        let b = j[10usize].pose.position;
                        let thumb = j[5usize].pose.position;
                        let gap = (b.x - thumb.x).hypot(b.y - thumb.y).hypot(b.z - thumb.z);
                        self.pinched[i] = gap < if self.pinched[i] { 0.035 } else { 0.022 };
                        return Some([
                            p.x,
                            p.y,
                            p.z,
                            p.x - a.x,
                            p.y - a.y,
                            p.z - a.z,
                            self.pinched[i] as u8 as f32,
                        ]);
                    }
                }
            }
            self.pinched[i] = false;
            let loc = self.spaces[i].locate(base, time).ok()?;
            if !loc
                .location_flags
                .contains(pos | xr::SpaceLocationFlags::ORIENTATION_VALID)
            {
                return None;
            }
            let p = loc.pose.position;
            let q = loc.pose.orientation;
            let down = self
                .fire
                .state(session, self.paths[i])
                .is_ok_and(|b| b.is_active && b.current_state);
            Some([
                p.x,
                p.y,
                p.z,
                -2. * (q.x * q.z + q.w * q.y),
                2. * (q.w * q.x - q.y * q.z),
                2. * (q.x * q.x + q.y * q.y) - 1.,
                down as u8 as f32,
            ])
        })
    }
}
