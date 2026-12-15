package dev.threert.play.menu;

import java.nio.charset.StandardCharsets;
import java.util.List;

/** Pure JVM tests for the second screen's key discovery. Run with assertions enabled. */
public final class KeyScanTest {
    static List<String> scan(String js) { return KeyScan.scan(js.getBytes(StandardCharsets.UTF_8)); }

    public static void main(String[] args) {
        // KeyboardEvent.code literals, minified or not, ordered letters → digits → named → arrows.
        List<String> keys = scan("addEventListener('keydown',e=>{switch(e.code){case\"ArrowUp\":u();break;"
            + "case\"KeyE\":use();break;case 'Digit2':gun(2);break;case`ShiftLeft`:run=!0}})");
        assert keys.equals(List.of("KeyE", "Digit2", "ShiftLeft", "ArrowUp")) : keys;
        // KeyboardEvent.key with one character, either side of the comparison, any case.
        keys = scan("onkeyup=function(n){if(n.key===\"m\")map();if('R'==n.key)reload();if(n.key.toLowerCase()==='q')quit()}");
        assert keys.equals(List.of("KeyM", "KeyQ", "KeyR")) : keys;
        keys = scan("document.addEventListener('keydown',e=>{if(e.key===' ')jump();if(e.key==='Escape')menu()})");
        assert keys.equals(List.of("Escape", "Space")) : keys;
        // String literals in a file that never reads a key event mean nothing.
        assert scan("const names=['KeyE','Space','Enter'];console.log(names)").isEmpty();
        // Each key once, however often it appears.
        keys = scan("e.code==='KeyW'||e.code==='KeyW'||e.code==='KeyW'");
        assert keys.equals(List.of("KeyW")) : keys;
        assert KeyScan.rank("KeyA") < KeyScan.rank("Digit1") && KeyScan.rank("Enter") < KeyScan.rank("ArrowLeft");
        System.out.println("KeyScanTest passed");
    }
}
