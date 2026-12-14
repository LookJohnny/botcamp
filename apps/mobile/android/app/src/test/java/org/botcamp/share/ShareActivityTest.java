package org.botcamp.share;

import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.os.Looper;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.EditText;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;
import org.robolectric.shadows.ShadowAlertDialog;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.robolectric.Shadows.shadowOf;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = {26, 27, 31, 35})
public class ShareActivityTest {
    private static final String SITE = "https://camp.example.org";
    private static final String TEXT = "  杭州周六 🎾 单打 + %23 #1\n条件 ?&=\n";
    private static final String CONTINUE = "继续到 BotCamp";

    private Intent message(String text) {
        return new Intent(Intent.ACTION_SEND).setType("text/plain")
            .putExtra(Intent.EXTRA_TEXT, text);
    }

    private ShareActivity start(Intent intent) {
        var activity = Robolectric.buildActivity(ShareActivity.class, intent).setup().get();
        assertEquals("BotCamp", activity.getString(R.string.app_name));
        return activity;
    }

    private <T extends View> T find(View root, Class<T> type, String title) {
        if (type.isInstance(root) && (title == null || title.contentEquals(((Button) root).getText())))
            return type.cast(root);
        if (root instanceof ViewGroup group) {
            for (int i = 0; i < group.getChildCount(); i++) {
                T child = find(group.getChildAt(i), type, title);
                if (child != null) return child;
            }
        }
        return null;
    }

    private EditText draft(ShareActivity activity) {
        return find(activity.getWindow().getDecorView(), EditText.class, null);
    }

    private Button button(ShareActivity activity, String name) {
        Button b = find(activity.getWindow().getDecorView(), Button.class, name);
        assertNotNull(b);
        return b;
    }

    private AlertDialog click(ShareActivity activity, String label) {
        Button b = button(activity, label);
        assertTrue(b.isEnabled());
        assertTrue(b.performClick());
        shadowOf(Looper.getMainLooper()).idle();
        AlertDialog dialog = ShadowAlertDialog.getLatestAlertDialog();
        assertTrue(dialog.isShowing());
        return dialog;
    }

    private void press(AlertDialog dialog, int id) {
        assertTrue(dialog.getButton(id).performClick());
        shadowOf(Looper.getMainLooper()).idle();
    }

    private void configure(ShareActivity activity, String base) {
        AlertDialog dialog = click(activity, "设置可信站点");
        EditText field = find(dialog.getWindow().getDecorView(), EditText.class, null);
        field.setText(base);
        press(dialog, AlertDialog.BUTTON_POSITIVE);
        assertFalse(dialog.isShowing());
    }

    @Test public void requiresTwoApprovalsAndUsesOnlyTheEnteredOrigin() {
        ShareActivity a = start(message(TEXT).putExtra("site", "https://other.example.org"));
        assertEquals(TEXT, draft(a).getText().toString());
        assertFalse(button(a, CONTINUE).isEnabled());
        assertFalse(draft(a).isSaveEnabled());
        assertNotEquals(0, a.getWindow().getAttributes().flags & WindowManager.LayoutParams.FLAG_SECURE);
        assertNull(shadowOf(a).getNextStartedActivity());
        configure(a, "HTTPS://Camp.Example.ORG:443/");
        assertNull(shadowOf(a).getNextStartedActivity());
        AlertDialog dialog = click(a, CONTINUE);
        assertNull(shadowOf(a).getNextStartedActivity());
        press(dialog, AlertDialog.BUTTON_POSITIVE);
        Intent web = shadowOf(a).getNextStartedActivity();
        assertEquals(Intent.ACTION_VIEW, web.getAction());
        assertEquals("camp.example.org", web.getData().getHost());
        assertEquals("https", web.getData().getScheme());
        assertNull(web.getData().getQuery());
        assertEquals("bc-share=" + TEXT, web.getData().getFragment());
        assertTrue(a.isFinishing());
        assertEquals(0, draft(a).length());
        assertEquals(1, a.getSharedPreferences("botcamp", Context.MODE_PRIVATE).getAll().size());
    }

    @Test public void rejectsUnsafeOriginWithoutLosingTheDraft() {
        ShareActivity a = start(message(TEXT));
        AlertDialog dialog = click(a, "设置可信站点");
        EditText input = find(dialog.getWindow().getDecorView(), EditText.class, null);
        for (String site : new String[]{"http://camp.example.org", SITE + "?a=b", SITE + "@other.example.org"}) {
            input.setText(site);
            press(dialog, AlertDialog.BUTTON_POSITIVE);
            assertTrue(dialog.isShowing());
            assertNotNull(input.getError());
            assertFalse(button(a, CONTINUE).isEnabled());
        }
        press(dialog, AlertDialog.BUTTON_NEGATIVE);
        assertEquals(TEXT, draft(a).getText().toString());
        assertNull(shadowOf(a).getNextStartedActivity());
    }

    @Test public void changingSiteDuringReviewCancelsDispatch() {
        ShareActivity a = start(message(TEXT));
        configure(a, SITE);
        AlertDialog dialog = click(a, CONTINUE);
        a.getSharedPreferences("botcamp", Context.MODE_PRIVATE).edit()
            .putString("site", "https://new.example.org").apply();
        press(dialog, AlertDialog.BUTTON_POSITIVE);
        assertNull(shadowOf(a).getNextStartedActivity());
        assertEquals(TEXT, draft(a).getText().toString());
        assertFalse(a.isFinishing());
    }

    @Test public void cancelAndDiscardDoNotOpenAnything() {
        ShareActivity a = start(message(TEXT));
        configure(a, SITE);
        press(click(a, CONTINUE), AlertDialog.BUTTON_NEGATIVE);
        assertEquals(TEXT, draft(a).getText().toString());
        button(a, "丢弃草稿").performClick();
        assertEquals(0, draft(a).length());
        assertTrue(a.isFinishing());
        assertNull(shadowOf(a).getNextStartedActivity());
    }

    @Test public void unsupportedInputAndHistoryAreNeverDispatched() {
        for (Intent input : new Intent[]{
                message(TEXT).setType("text/html"), message(TEXT).setAction(Intent.ACTION_SEND_MULTIPLE),
                message(TEXT).addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY), message("   "),
                message("a\0b"), message("a\u0085b"), message("x".repeat(4001)), message(null)
        }) {
            ShareActivity a = start(input);
            assertEquals(0, draft(a).length());
            assertFalse(button(a, CONTINUE).isEnabled());
            assertNull(shadowOf(a).getNextStartedActivity());
            a.finish();
        }
    }

    @Test public void userCanRedactAndChooseAPortBeforeOpening() {
        ShareActivity a = start(message("前缀 999 " + TEXT));
        configure(a, SITE + ":8443");
        draft(a).setText("🎾".repeat(2000));
        assertTrue(button(a, CONTINUE).isEnabled());
        draft(a).append("x");
        assertFalse(button(a, CONTINUE).isEnabled());
        draft(a).setText(TEXT);
        press(click(a, CONTINUE), AlertDialog.BUTTON_POSITIVE);
        Intent web = shadowOf(a).getNextStartedActivity();
        assertEquals(8443, web.getData().getPort());
        assertEquals("bc-share=" + TEXT, web.getData().getFragment());
        assertFalse(web.getDataString().contains("999"));
        assertNull(web.getExtras());
        assertNull(shadowOf(a).getNextStartedActivity());
    }

    @Test public void usesCompatibleNavigationBarForDay() {
        checkBars(true);
    }

    @Test @Config(qualifiers = "night")
    public void usesCompatibleNavigationBarForNight() {
        checkBars(false);
    }

    private void checkBars(boolean day) {
        ShareActivity a = start(message(TEXT));
        assertEquals(day, a.getResources().getBoolean(R.bool.light_bars));
        var attribute = new android.util.TypedValue();
        boolean hasLightBars = a.getTheme().resolveAttribute(
            android.R.attr.windowLightNavigationBar, attribute, true);
        if (android.os.Build.VERSION.SDK_INT < 27) {
            assertFalse(hasLightBars);
            assertEquals(android.graphics.Color.BLACK, a.getWindow().getNavigationBarColor());
        } else {
            assertTrue(hasLightBars);
            assertEquals(day, attribute.data != 0);
        }
    }
}
