use super::*;

fn folder(id: &str) -> Folder {
    Folder {
        id: id.into(),
        title: format!("收藏夹 {id}"),
        url: format!("https://www.bilibili.com/medialist/detail/ml{id}"),
        count: None,
    }
}

fn item(id: &str) -> Item {
    Item {
        id: id.into(),
        title: format!("视频 {id}"),
        url: format!("https://www.bilibili.com/video/{id}/"),
        author: Some("作者".into()),
        duration: Some(60.0),
        available: true,
    }
}

fn source(account: &str) -> Source {
    Source {
        id: source_id(Platform::Bilibili, account, "1"),
        platform: Platform::Bilibili,
        account_key: account.into(),
        folder: folder("1"),
        enabled: true,
        synced_at: None,
        error: None,
        items: Vec::new(),
    }
}

#[test]
fn first_sync_establishes_baseline_and_later_ids_are_new() {
    let mut source = source("account-a");
    apply_sync(&mut source, Ok(vec![item("BVfirst")]), "first".into()).unwrap();
    assert!(!source.items[0].is_new);
    assert_eq!(source.synced_at.as_deref(), Some("first"));
    apply_sync(&mut source, Ok(vec![item("BVfirst"), item("BVsecond")]), "second".into()).unwrap();
    assert!(!source.items[0].is_new);
    assert!(source.items[1].is_new);
    assert_eq!(source.items[1].state, ItemState::Pending);
}

#[test]
fn an_empty_successful_baseline_still_detects_the_next_new_video() {
    let mut source = source("account-a");
    apply_sync(&mut source, Ok(Vec::new()), "first".into()).unwrap();
    apply_sync(&mut source, Ok(vec![item("BVnew")]), "second".into()).unwrap();
    assert!(source.items[0].is_new);
}

#[test]
fn refresh_preserves_every_processing_state_and_updates_metadata() {
    let mut source = source("account-a");
    let states = [ItemState::Pending, ItemState::Submitted, ItemState::Done, ItemState::Ignored];
    source.synced_at = Some("old".into());
    source.items = states
        .iter()
        .enumerate()
        .map(|(index, state)| CatalogItem {
            media: item(&format!("BV{index}")),
            state: *state,
            is_new: index == 0,
        })
        .collect();
    let items = states
        .iter()
        .enumerate()
        .map(|(index, _)| {
            let mut media = item(&format!("BV{index}"));
            media.title = format!("新标题 {index}");
            media
        })
        .collect();
    apply_sync(&mut source, Ok(items), "new".into()).unwrap();
    for (index, state) in states.iter().enumerate() {
        assert_eq!(source.items[index].state, *state);
        assert_eq!(source.items[index].is_new, index == 0);
        assert_eq!(source.items[index].media.title, format!("新标题 {index}"));
    }
}

#[test]
fn failed_sync_keeps_cache_and_baseline_instead_of_becoming_empty() {
    let mut source = source("account-a");
    apply_sync(&mut source, Ok(vec![item("BVold")]), "old".into()).unwrap();
    source.items[0].state = ItemState::Done;
    apply_sync(&mut source, Err(()), "failed".into()).unwrap();
    assert_eq!(source.items.len(), 1);
    assert_eq!(source.items[0].state, ItemState::Done);
    assert_eq!(source.synced_at.as_deref(), Some("old"));
    assert_eq!(source.error.as_deref(), Some(Error::Sync.message()));
    apply_sync(&mut source, Ok(vec![item("BVold")]), "recovered".into()).unwrap();
    assert!(source.error.is_none());
}

#[test]
fn first_failure_does_not_mark_existing_history_as_new_after_recovery() {
    let mut source = source("account-a");
    apply_sync(&mut source, Err(()), "failed".into()).unwrap();
    assert!(source.synced_at.is_none());
    apply_sync(&mut source, Ok(vec![item("BVhistory")]), "first-success".into()).unwrap();
    assert!(!source.items[0].is_new);
}

#[test]
fn duplicate_videos_are_merged_once_and_unavailable_items_remain_visible() {
    let mut source = source("account-a");
    let mut unavailable = item("BVgone");
    unavailable.available = false;
    apply_sync(
        &mut source,
        Ok(vec![item("BVone"), item("BVone"), unavailable]),
        "first".into(),
    )
    .unwrap();
    assert_eq!(source.items.len(), 2);
    assert!(!source.items[1].media.available);
}

#[test]
fn rejected_network_data_never_overwrites_the_snapshot() {
    let mut source = source("account-a");
    apply_sync(&mut source, Ok(vec![item("BVvalid")]), "baseline".into()).unwrap();
    let mut poisoned = item("BVbad");
    poisoned.url = "https://127.0.0.1/private".into();
    apply_sync(&mut source, Ok(vec![poisoned]), "bad".into()).unwrap();
    assert_eq!(source.items[0].media.id, "BVvalid");
    apply_sync(&mut source, Ok(vec![item("BVduplicate"); MAX_ITEMS + 1]), "large".into()).unwrap();
    assert_eq!(source.items[0].media.id, "BVvalid");
    assert_eq!(source.synced_at.as_deref(), Some("baseline"));
}

#[test]
fn selected_sources_are_scoped_to_current_account_not_titles() {
    let old = source("account-a");
    let mut catalog = Catalog { sources: vec![old] };
    select(
        &mut catalog,
        Platform::Bilibili,
        "account-b",
        vec![folder("1")],
        &["1".into()],
    )
    .unwrap();
    assert!(!catalog.sources[0].enabled);
    assert!(catalog.sources[1].enabled);
    assert_ne!(catalog.sources[0].id, catalog.sources[1].id);
    let statuses = vec![AuthStatus {
        platform: Platform::Bilibili,
        connected: true,
        account_key: Some("account-b".into()),
    }];
    assert_eq!(visible(&catalog, &statuses).sources.len(), 1);
    let mut renamed = folder("1");
    renamed.title = "重命名".into();
    select(&mut catalog, Platform::Bilibili, "account-b", vec![renamed], &["1".into()]).unwrap();
    assert_eq!(catalog.sources.len(), 2);
    assert_eq!(catalog.sources[1].folder.title, "重命名");
    assert!(visible(&catalog, &[]).sources.is_empty());
}

#[test]
fn expired_or_externally_replaced_accounts_are_disabled_until_reselected() {
    let mut catalog = Catalog {
        sources: vec![source("old-account")],
    };
    let accounts = [AuthStatus {
        platform: Platform::Bilibili,
        connected: true,
        account_key: Some("new-account".into()),
    }];
    assert!(disable_other_accounts(&mut catalog, &accounts));
    assert!(!catalog.sources[0].enabled);
    assert!(!disable_other_accounts(&mut catalog, &accounts));
    let old = [AuthStatus {
        platform: Platform::Bilibili,
        connected: true,
        account_key: Some("old-account".into()),
    }];
    disable_other_accounts(&mut catalog, &old);
    assert!(!catalog.sources[0].enabled);
}

#[test]
fn unselected_sources_are_disabled_and_unknown_ids_fail_before_mutation() {
    let mut catalog = Catalog {
        sources: vec![source("account-a")],
    };
    assert_eq!(
        select(
            &mut catalog,
            Platform::Bilibili,
            "account-a",
            vec![folder("1")],
            &["not-owned".into()]
        ),
        Err(Error::Selection)
    );
    assert!(catalog.sources[0].enabled);
    select(&mut catalog, Platform::Bilibili, "account-a", vec![folder("1")], &[]).unwrap();
    assert!(!catalog.sources[0].enabled);
}

#[test]
fn folder_selection_is_bounded_and_source_ids_are_fixed_length() {
    let folders: Vec<_> = (0..=MAX_SELECTED).map(|index| folder(&index.to_string())).collect();
    let ids: Vec<_> = folders.iter().map(|folder| folder.id.clone()).collect();
    assert_eq!(
        select(&mut Catalog::default(), Platform::Bilibili, "account-a", folders, &ids),
        Err(Error::Selection)
    );
    let id = source_id(Platform::Bilibili, &"a".repeat(256), &"folder".repeat(256));
    assert!(id.len() < 160);
    assert!(!id.contains("folder"));
    assert_ne!(
        source_id(Platform::Bilibili, "ab", "c"),
        source_id(Platform::Bilibili, "a", "bc")
    );
}

#[test]
fn invalid_state_batch_is_atomic_and_submitted_clears_new_badge() {
    let mut source = source("account-a");
    source.synced_at = Some("baseline".into());
    apply_sync(&mut source, Ok(vec![item("BVnew")]), "now".into()).unwrap();
    let id = source.id.clone();
    let mut catalog = Catalog { sources: vec![source] };
    assert_eq!(
        set_state(&mut catalog, &id, &["BVnew".into(), "missing".into()], ItemState::Submitted),
        Err(Error::Items)
    );
    assert_eq!(catalog.sources[0].items[0].state, ItemState::Pending);
    set_state(&mut catalog, &id, &["BVnew".into()], ItemState::Submitted).unwrap();
    assert!(!catalog.sources[0].items[0].is_new);
    assert_eq!(catalog.sources[0].items[0].state, ItemState::Submitted);
    let restored: Catalog = serde_json::from_slice(&serde_json::to_vec(&catalog).unwrap()).unwrap();
    assert_eq!(restored.sources[0].items[0].state, ItemState::Submitted);
}
