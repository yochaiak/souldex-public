use super::{Refusal, LESSONS, WIDTH};
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Profile(u8);
impl Profile {
    pub fn parse(bytes: &[u8]) -> Result<Self, Refusal> {
        match bytes {
            [1, w, LESSONS, m] if *w == WIDTH as u8 && *m != 0 && *m & 0x81 == 0 => Ok(Self(*m)),
            _ => Err(Refusal::Invalid),
        }
    }
    pub fn orders(self) -> u8 {
        self.0
    }
    pub fn bytes(self) -> [u8; 4] {
        [1, WIDTH as u8, LESSONS, self.0]
    }
}
