fn main() {
    println!("cargo:rerun-if-changed=../web/dist");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        // webview2-com-sys uses registry & ETW symbols from advapi32
        println!("cargo:rustc-link-lib=advapi32");
    }
}
