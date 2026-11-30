package com.etumobileapp

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import expo.modules.notifications.service.delegates.ExpoSchedulingDelegate
import kotlin.concurrent.thread

// expo-notifications sets each daily alarm at a fixed instant and only works out the next one after it fires.
class TimeZoneChangedReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Intent.ACTION_TIMEZONE_CHANGED) {
      return
    }
    val pending = goAsync()
    thread {
      try {
        ExpoSchedulingDelegate(context.applicationContext).setupScheduledNotifications()
      } finally {
        pending.finish()
      }
    }
  }
}
