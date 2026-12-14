package org.botcamp.share;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/** A review surface. Only a manually confirmed site is persisted. */
public final class ShareActivity extends Activity {
    private LinearLayout body;
    private EditText draft;
    private TextView site, feedback, counter;
    private Button send;
    private SharedPreferences prefs;

    private int dp(int amount) {
        return Math.round(amount * getResources().getDisplayMetrics().density);
    }

    private TextView label(String text, int size, int color, int spacing) {
        TextView v = new TextView(this);
        v.setText(text);
        v.setTextColor(color);
        v.setTextSize(size);
        v.setLineSpacing(dp(2), 1);
        v.setPadding(0, dp(spacing), 0, dp(6));
        body.addView(v);
        return v;
    }

    private Button button(String title, boolean primary, View.OnClickListener click) {
        Button b = new Button(this);
        b.setText(title);
        b.setTextSize(16);
        b.setAllCaps(false);
        b.setTextColor(primary ? Color.WHITE : getColor(R.color.accent));
        GradientDrawable shape = new GradientDrawable();
        shape.setCornerRadius(dp(9));
        shape.setColor(primary ? getColor(R.color.primary) : Color.TRANSPARENT);
        b.setBackground(new RippleDrawable(ColorStateList.valueOf(0x287DCCA0), shape, null));
        b.setOnClickListener(click);
        // Also guard the final consent button against obscured touches.
        b.setFilterTouchesWhenObscured(true);
        body.addView(b);
        return b;
    }

    private String siteOrigin() {
        return SharePayload.origin(prefs.getString("site", ""));
    }

    private void update() {
        String base = siteOrigin(), text = draft.getText().toString();
        site.setText(base == null ? "尚未设置 BotCamp 站点" : base);
        counter.setText(text.length() + " / " + SharePayload.LIMIT);
        boolean ok = base != null && SharePayload.valid(text);
        send.setEnabled(ok);
        send.setAlpha(ok ? 1 : 0.45f);
    }

    private void configureSite() {
        EditText field = new EditText(this);
        field.setSingleLine(true);
        field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        field.setHint("https://camp.example.org");
        field.setText(siteOrigin());
        field.setSaveEnabled(false);
        AlertDialog dialog = new AlertDialog.Builder(this)
            .setTitle("设置可信站点")
            .setMessage("仅填写自己认可的 BotCamp HTTPS 域名和可选端口。不要照抄共享内容推荐的网址。")
            .setView(field).setNegativeButton("取消", null)
            .setPositiveButton("确认站点", null).show();
        Button save = dialog.getButton(AlertDialog.BUTTON_POSITIVE);
        save.setFilterTouchesWhenObscured(true);
        save.setOnClickListener(v -> {
            String base = SharePayload.origin(field.getText().toString());
            if (base == null) {
                field.setError("请填写 HTTPS 域名，不含账号、路径或参数");
                return;
            }
            prefs.edit().putString("site", base).apply();
            update();
            dialog.dismiss();
        });
    }

    private void review() {
        final String base = siteOrigin(), text = draft.getText().toString();
        if (base == null || !base.equals(site.getText().toString()) || !SharePayload.valid(text)) {
            update();
            return;
        }
        AlertDialog dialog = new AlertDialog.Builder(this)
            .setTitle("继续到 " + base + " ？")
            .setMessage("浏览器会收到这段文字。请使用可信浏览器，并在网页核对账号与草稿。")
            .setNegativeButton("返回修改", null)
            .setPositiveButton("打开草稿", (unused, which) -> {
                if (!base.equals(siteOrigin())) { update(); return; }
                Intent web = new Intent(Intent.ACTION_VIEW, Uri.parse(SharePayload.link(base, text)));
                web.addCategory(Intent.CATEGORY_BROWSABLE);
                try {
                    startActivity(web);
                    draft.setText("");
                    finish();
                } catch (ActivityNotFoundException | SecurityException e) {
                    feedback.setText("无法打开浏览器，请检查默认浏览器设置。");
                }
            }).show();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setFilterTouchesWhenObscured(true);
    }

    @Override public Object onRetainNonConfigurationInstance() {
        return draft.getText().toString();
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        prefs = getSharedPreferences("botcamp", MODE_PRIVATE);
        ScrollView root = new ScrollView(this);
        root.setFitsSystemWindows(true);
        body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(dp(22), dp(24), dp(22), dp(24));
        root.addView(body);
        setContentView(root);

        label("✦  BotCamp", 18, getColor(R.color.accent), 0).setTypeface(Typeface.DEFAULT_BOLD);
        label("核对分享内容", 26, getColor(R.color.ink), 18).setTypeface(Typeface.DEFAULT_BOLD);
        label("删去客户信息、私人底价和机密。继续后文字会出现在网址片段中，浏览器历史或同步记录可能保留副本。", 15, getColor(R.color.muted), 2);
        draft = new EditText(this);
        draft.setHint("在其他应用分享纯文本，或在这里输入");
        draft.setGravity(android.view.Gravity.TOP);
        draft.setMinLines(5);
        GradientDrawable surface = new GradientDrawable();
        surface.setStroke(dp(1), getColor(R.color.line));
        surface.setColor(getColor(R.color.surface));
        surface.setCornerRadius(dp(9));
        draft.setBackground(surface);
        draft.setTextColor(getColor(R.color.ink));
        draft.setHintTextColor(getColor(R.color.muted));
        draft.setPadding(dp(12), dp(10), dp(12), dp(10));
        draft.setSaveEnabled(false);
        draft.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        draft.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE |
            InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        draft.setImeOptions(android.view.inputmethod.EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
        body.addView(draft);
        counter = label("", 14, getColor(R.color.muted), 0);
        site = label("", 17, getColor(R.color.ink), 12);
        button("设置可信站点", false, v -> configureSite());
        feedback = label("", 15, getColor(R.color.warning), 0);
        feedback.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        send = button("继续到 BotCamp", true, v -> review());
        button("丢弃草稿", false, v -> { draft.setText(""); finish(); });

        draft.addTextChangedListener(new TextWatcher() {
            public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            public void onTextChanged(CharSequence s, int start, int before, int count) {}
            public void afterTextChanged(Editable s) {
                feedback.setText(s.length() > SharePayload.LIMIT ? "请缩短至 4000 以内，表情符号可能占两位。" : "");
                update();
            }
        });

        Intent input = getIntent();
        setIntent(new Intent());
        if (getLastNonConfigurationInstance() instanceof String) {
            draft.setText((String) getLastNonConfigurationInstance());
        } else if (state == null && Intent.ACTION_SEND.equals(input.getAction()) &&
                (input.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0) {
            String text = null;
            try {
                if ("text/plain".equals(input.getType())) {
                    CharSequence content = input.getCharSequenceExtra(Intent.EXTRA_TEXT);
                    if (content != null && content.length() <= SharePayload.LIMIT) text = content.toString();
                }
            } catch (RuntimeException ignored) {
                // Discard malformed parcels without logging their contents.
            }
            if (SharePayload.valid(text)) draft.setText(text);
            else feedback.setText("请从原应用选择 1 至 4000 位纯文本分享，内容未导入。");
        }
        update();
    }

    @Override protected void onResume() {
        super.onResume();
        update();
    }
}
