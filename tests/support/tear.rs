//! One synchronous Rune window per Tear trial. Each action drives its own
//! frames and checks the resulting UI before offering the next choices.
use serde_json::{json, value::to_raw_value};
use std::{
    collections::BTreeMap,
    panic::{AssertUnwindSafe, catch_unwind},
};
use tear_mbt_core::{
    Acted, Checked, ChoiceWire, ChoicesReply, FailureWire, GuidedConfig, HostAdapter, HostError,
    Idle, Need, Opened, Reply, TestInfo, replay_guided, run_guided,
};

type Action = &'static str;

struct Window<S> {
    id: Action,
    open: fn() -> S,
    choices: fn(&S) -> Vec<Action>,
    step: fn(&mut S, Action) -> Action,
    state: Option<S>,
    hits: BTreeMap<Action, usize>,
}

impl<S> HostAdapter for Window<S> {
    fn answer(&mut self, need: Need) -> Reply {
        match need {
            Need::Describe => Reply::Described(Ok(vec![TestInfo {
                id: self.id.into(),
                hosts: vec!["window".into()],
                description: None,
                max_steps: None,
                bug: None,
                services: None,
                concurrency: None,
                allow_pending: None,
                processes: None,
                cover: None,
            }])),
            Need::Open { .. } => {
                self.state = Some((self.open)());
                Reply::Opened(Ok(Opened::default()))
            }
            Need::Choices { .. } => {
                let choices = (self.choices)(self.state.as_ref().unwrap())
                    .into_iter()
                    .map(|op| ChoiceWire::Exact {
                        weight: None,
                        action: to_raw_value(&json!({"op": op})).unwrap(),
                    })
                    .collect();
                Reply::Choices(Ok(ChoicesReply {
                    choices,
                    ..Default::default()
                }))
            }
            Need::Act { action, .. } => {
                let state = self.state.as_mut().unwrap();
                let op = (self.choices)(state)
                    .into_iter()
                    .find(|&op| action["op"] == op)
                    .expect("Tear must choose an offered action");
                // Surface assertion failures to Tear so it can shrink by identity.
                // A failed runtime is dropped at Close and never reused.
                let result = catch_unwind(AssertUnwindSafe(|| (self.step)(state, op)));
                Reply::Acted(match result {
                    Ok(label) => {
                        *self.hits.entry(label).or_default() += 1;
                        Ok(Acted {
                            result: json!(label),
                            commands: vec![],
                            state: None,
                            events: vec![],
                            log: None,
                        })
                    }
                    Err(payload) => {
                        let message = payload
                            .downcast_ref::<String>()
                            .map(String::as_str)
                            .or_else(|| payload.downcast_ref::<&str>().copied())
                            .unwrap_or("window panic");
                        Err(HostError::assertion(FailureWire {
                            name: Some(format!(
                                "{op}: {}",
                                message.lines().next().unwrap_or("panic")
                            )),
                            message: message.into(),
                            expected: None,
                            observed: None,
                            pattern: None,
                            known_bug: false,
                            issue: None,
                        }))
                    }
                })
            }
            Need::Settle => Reply::Settled(Ok(Idle::default())),
            Need::Turn { .. } => Reply::Turned(Ok(Idle::default())),
            Need::Reply { .. } => Reply::Replied(Ok(Idle::default())),
            Need::Check { .. } => Reply::Checked(Ok(Checked::default())),
            Need::Close => {
                self.state = None;
                Reply::Done(Ok(()))
            }
            _ => panic!("unexpected async request for synchronous Rune window"),
        }
    }
}

pub fn run<S>(
    id: Action,
    open: fn() -> S,
    choices: fn(&S) -> Vec<Action>,
    step: fn(&mut S, Action) -> Action,
    required: &[&str],
) {
    let mut host = Window {
        id,
        open,
        choices,
        step,
        state: None,
        hits: BTreeMap::new(),
    };
    let config = GuidedConfig {
        seed: std::env::var("GLASS_SEED").map_or(42, |s| s.parse().expect("numeric seed")),
        runs: 50,
        max_steps: 12,
        ..Default::default()
    };
    let token = std::env::var("GLASS_REPLAY").ok();
    let report = match &token {
        Some(t) => replay_guided(&mut host, t, &config).expect("valid Tear model token"),
        None => run_guided(&mut host, &config),
    };
    if let Some(f) = report.failure {
        let actions: Vec<_> = f.steps.iter().map(|s| &s.step).collect();
        panic!(
            "{id}: {:?}; {} -> {} steps in {} shrink trials\n{actions:?}\nGLASS_REPLAY={} cargo test --locked --test {} {id} -- --exact",
            f.kind,
            f.unshrunk_steps,
            actions.len(),
            f.shrink_trials,
            f.replay_token,
            env!("CARGO_CRATE_NAME")
        );
    }
    eprintln!(
        "{id}: {} trials, {} steps; {:?}",
        report.runs_executed, report.total_steps, host.hits
    );
    if token.is_some() {
        assert!(report.total_steps > 0, "empty replay");
        for step in report.steps {
            eprintln!("{:?}", step.step);
        }
    } else {
        assert_eq!(report.runs_executed, config.runs, "all trials completed");
        assert_eq!(
            report.total_steps,
            config.runs * config.max_steps,
            "full traces"
        );
        for label in required {
            assert!(
                host.hits.contains_key(label),
                "{id}: missing coverage for {label}"
            );
        }
    }
}
