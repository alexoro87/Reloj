package com.alexoro.medihora;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(MediPushPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
