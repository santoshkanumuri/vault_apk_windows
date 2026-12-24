//! How many items each tile of Home's summary shows (`src/lib/homeTiles.ts`). Counts only: nothing here reads an
//! item, and a PIN gives away no more than that it exists.

use std::collections::BTreeMap;

use serde::Serialize;

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Counts {
    pub cards: u32,
    pub logins: u32,
    pub codes: u32,
    pub notes: u32,
    pub questions: u32,
    pub autofill: u32,
    pub pins: u32,
}

impl Counts {
    /// `items`: how many there are of each type (`UnlockedVault::entry_counts`); `notes`: the notes, which have a
    /// table of their own.
    pub fn new(items: &BTreeMap<String, u32>, notes: u32) -> Self {
        let mut counts = Self { notes, ..Self::default() };
        for (item_type, count) in items {
            if let Some(tile) = counts.tile(item_type) {
                *tile += count;
            }
        }
        counts
    }

    /// The tile an item of this type counts under.
    fn tile(&mut self, item_type: &str) -> Option<&mut u32> {
        Some(match item_type {
            // Other cards are in the wallet that Cards opens.
            "CARD" | crate::item_types::PASS => &mut self.cards,
            "PASSWORD" => &mut self.logins,
            "AUTHENTICATOR" => &mut self.codes,
            "QUESTION" => &mut self.questions,
            "AUTOFILL" => &mut self.autofill,
            "NOTE" => &mut self.notes,
            crate::item_types::PIN => &mut self.pins,
            _ => return None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Fails for a new item type that Home's summary would leave out.
    #[test]
    fn every_item_type_counts_under_a_tile() {
        for item_type in crate::item_types::every_known() {
            assert!(Counts::default().tile(item_type).is_some(), "Home has no tile for {item_type}");
        }
        assert!(Counts::default().tile("FUTURE").is_none());
    }

    #[test]
    fn pins_and_other_cards_are_counted() {
        let items = [("CARD", 2), ("PASS", 3), ("PIN", 4), ("PASSWORD", 1)].map(|(kind, count)| (kind.to_owned(), count)).into();
        assert_eq!(Counts::new(&items, 5), Counts { cards: 5, logins: 1, notes: 5, pins: 4, ..Counts::default() });
    }
}
