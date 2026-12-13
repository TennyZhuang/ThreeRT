//! A single producer/consumer handoff. There is never a queue of render jobs:
//! only the last submitted surface image may be owned by the display thread.
//! The render owner must reclaim it before acquiring, resizing or detaching.
use std::{
    sync::mpsc::{Receiver, SyncSender, sync_channel},
    thread::{self, JoinHandle},
};

pub struct Presenter<T, R> {
    send: Option<SyncSender<T>>,
    done: Receiver<R>,
    worker: Option<JoinHandle<()>>,
    pending: bool,
}

impl<T: Send + 'static, R: Send + 'static> Presenter<T, R> {
    pub fn new(post: impl Fn(T) -> R + Send + 'static) -> std::io::Result<Self> {
        let (send, jobs) = sync_channel::<T>(1);
        let (complete, done) = sync_channel(1);
        let worker = thread::Builder::new()
            .name("ThreeRT-display".into())
            .spawn(move || {
                for job in jobs {
                    if complete.send(post(job)).is_err() {
                        break;
                    }
                }
            })?;
        Ok(Self {
            send: Some(send),
            done,
            worker: Some(worker),
            pending: false,
        })
    }

    pub fn handoff(&mut self, frame: T) -> Result<(), T> {
        if self.pending {
            return Err(frame);
        }
        self.send.as_ref().unwrap().send(frame).map_err(|e| e.0)?;
        self.pending = true;
        Ok(())
    }

    pub fn drain(&mut self) -> Result<Option<R>, String> {
        if !std::mem::take(&mut self.pending) {
            return Ok(None);
        }
        self.done
            .recv()
            .map(Some)
            .map_err(|_| "Display worker stopped".to_string())
    }
}

impl<T, R> Drop for Presenter<T, R> {
    fn drop(&mut self) {
        self.send.take();
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    #[test]
    fn bounded_handoff_never_loses_or_reorders_an_image() {
        let mut worker = Presenter::new(|n: u32| (n, thread::current().id())).unwrap();
        assert_eq!(worker.drain().unwrap(), None);
        for i in 0..128 {
            worker.handoff(i).unwrap();
            assert_eq!(worker.handoff(129), Err(129));
            let (value, thread) = worker.drain().unwrap().unwrap();
            assert_eq!(value, i);
            assert_ne!(thread, thread::current().id());
        }
    }

    #[test]
    fn dropping_with_an_in_flight_job_waits_for_its_completion() {
        let log = Arc::new(Mutex::new(Vec::<i32>::new()));
        let copy = log.clone();
        let mut worker = Presenter::new(move |n| copy.lock().unwrap().push(n)).unwrap();
        worker.handoff(32).unwrap();
        drop(worker);
        assert_eq!(*log.lock().unwrap(), [32]);
    }
}
