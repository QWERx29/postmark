//! 仅用内存库，不访问应用数据目录。
use super::*;

fn database() -> Connection {
    configure(Connection::open_in_memory().unwrap()).unwrap()
}

#[test]
fn schema_reopens_v1_without_replacing_data_and_rejects_newer_versions() {
    let db = database();
    assert_eq!(user_version(&db).unwrap(), 1);
    db.execute("INSERT INTO records(id,data) VALUES ('r', ?)", [r#"{"id":"r","wishId":"old"}"#]).unwrap();
    let mut db = configure(db).unwrap();
    let snapshot = bootstrap(&mut db).unwrap();
    assert_eq!(snapshot["tables"]["records"][0]["wishId"], "old");
    assert_eq!(snapshot["migration"]["done"], false);
    db.pragma_update(None, "user_version", 2).unwrap();
    assert!(configure(db).is_err());
}

#[test]
fn transaction_checks_final_references_and_rolls_back_all_tables() {
    let mut db = database();
    write::transaction(&mut db, &json!({"ops":[
        {"table":"records","op":"replace","rows":[{"id":"b","wishId":"w"},{"id":"a"}]},
        {"table":"wishes","op":"insert","rows":[{"id":"w","recordId":"b"}]},
        {"table":"trash_records","op":"upsert","rows":[{"id":"a"}]},
        {"table":"settings","op":"set","values":{"postmark_theme":"dark"}}
    ]})).unwrap();
    write::transaction(&mut db, &json!({"ops":[
        {"table":"wishes","op":"delete","ids":["w"]},
        {"table":"records","op":"upsert","rows":[{"id":"b","wishId":"w","title":"已改"}]}
    ]})).unwrap();
    let before = bootstrap(&mut db).unwrap();
    assert_eq!(before["tables"]["records"][0]["title"], "已改");
    let result = write::transaction(&mut db, &json!({"ops":[
        {"table":"settings","op":"set","values":{"postmark_theme":null}},
        {"table":"trash_records","op":"delete","ids":["a"]},
        {"table":"records","op":"upsert","rows":[{"id":"b","wishId":"missing"}]}
    ]}));
    assert!(matches!(result, Err(Error::Invalid(_))));
    assert_eq!(bootstrap(&mut db).unwrap(), before);
}

#[test]
fn failed_import_preserves_rows_and_success_is_idempotent() {
    let mut db = database();
    write::transaction(&mut db, &json!({"ops":[
        {"table":"meters","op":"insert","rows":[{"id":"old"}]}
    ]})).unwrap();
    let before = bootstrap(&mut db).unwrap();
    let invalid = json!({"keys":{"postmark_wish_items":r#"[{"id":"dup"},{"id":"dup"}]"#}});
    assert!(migration::migrate(&mut db, &invalid).is_err());
    assert_eq!(bootstrap(&mut db).unwrap(), before);
    let payload = json!({"keys":{
        "postmark_records":r#"[null,{"id":"r","name":"日戳"}]"#,
        "postmark_trash_mails":r#"[{"id":"m"}]"#,
        "postmark_record_history":r#"{"v":1,"entries":{"r":[{},{}],"empty":[]}}"#,
        "postmark_achievements":r#"{"v":1}"#,
        "postmark_db_disabled":"1",
        "postmark_theme":"dark"
    }});
    let first = migration::migrate(&mut db, &payload).unwrap();
    let report = &first["migration"]["report"];
    assert_eq!(report["tables"].as_object().unwrap().len(), 13);
    assert_eq!(report["tables"]["record_history"]["after"]["count"], 2);
    let again = migration::migrate(&mut db, &json!({})).unwrap();
    assert_eq!(again["alreadyDone"], true);
    assert_eq!(again["migration"], first["migration"]);
    let snapshot = bootstrap(&mut db).unwrap();
    assert_eq!(snapshot["tables"]["records"][0]["name"], "日戳");
    assert_eq!(snapshot["trash"]["mails"][0]["id"], "m");
    assert_eq!(snapshot["settings"], json!({"postmark_theme":"dark"}));
}
