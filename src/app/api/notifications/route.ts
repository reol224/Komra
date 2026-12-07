import { NextRequest, NextResponse } from 'next/server';
import webpush from 'web-push';
import { resolveOrganizationPrincipal, supabaseAdmin as supabase, type OrganizationPrincipal } from '@/lib/serverOrganization';

type SubscriptionInput = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  userAgent?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Configure web-push with VAPID keys only if they exist
if (process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(
    'mailto:security@komrasec.com',
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY
  );
}

export async function POST(request: NextRequest) {
  try {
    const principal = await resolveOrganizationPrincipal(request);
    if (!principal) {
      return NextResponse.json({ success: false, error: 'Sign in to manage notifications.' }, { status: 401 });
    }
    const body: unknown = await request.json();
    if (!isRecord(body)) {
      return NextResponse.json({ success: false, error: 'Invalid request.' }, { status: 400 });
    }
    const { action, subscription, notification } = body;

    switch (action) {
      case 'subscribe':
        if (!process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) {
          return NextResponse.json({ success: false, error: 'Push notifications not configured. VAPID keys missing.' }, { status: 503 });
        }
        if (!isRecord(subscription) || typeof subscription.endpoint !== 'string'
          || !isRecord(subscription.keys) || typeof subscription.keys.p256dh !== 'string'
          || typeof subscription.keys.auth !== 'string'
          || (subscription.userAgent !== undefined && typeof subscription.userAgent !== 'string')) {
          return NextResponse.json({ success: false, error: 'Invalid subscription.' }, { status: 400 });
        }
        return await handleSubscribe({
          endpoint: subscription.endpoint,
          keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth },
          userAgent: subscription.userAgent,
        }, principal);
      
      case 'unsubscribe':
        if (!isRecord(subscription) || typeof subscription.endpoint !== 'string') {
          return NextResponse.json({ success: false, error: 'Invalid subscription.' }, { status: 400 });
        }
        return await handleUnsubscribe(subscription.endpoint, principal);
      
      case 'send':
        if (!process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) {
          return NextResponse.json({ success: false, error: 'Push notifications not configured. VAPID keys missing.' }, { status: 503 });
        }
        if (principal.role !== 'admin') {
          return NextResponse.json({ success: false, error: 'Administrator access is required.' }, { status: 403 });
        }
        if (!isRecord(notification)) {
          return NextResponse.json({ success: false, error: 'Invalid notification.' }, { status: 400 });
        }
        return await handleSendNotification(notification, principal.organizationId);
      
      case 'trigger-security':
        if (!process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) {
          return NextResponse.json({ success: false, error: 'Push notifications not configured. VAPID keys missing.' }, { status: 503 });
        }
        if (principal.role !== 'admin') {
          return NextResponse.json({ success: false, error: 'Administrator access is required.' }, { status: 403 });
        }
        if (!isRecord(notification) || typeof notification.type !== 'string' || !isRecord(notification.details)) {
          return NextResponse.json({ success: false, error: 'Invalid notification.' }, { status: 400 });
        }
        return await handleSecurityNotification(notification.type, notification.details, principal.organizationId);
      
      default:
        return NextResponse.json({
          success: false,
          error: 'Invalid action'
        }, { status: 400 });
    }
  } catch (error) {
    console.error('Notification API error:', error);
    return NextResponse.json({
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error'
    }, { status: 500 });
  }
}

async function handleSubscribe(subscription: SubscriptionInput, principal: OrganizationPrincipal) {
  try {
    const { data, error } = await supabase.rpc('activate_organization_push_subscription', {
      p_organization_id: principal.organizationId,
      p_user_id: principal.userId,
      p_endpoint: subscription.endpoint,
      p_p256dh_key: subscription.keys.p256dh,
      p_auth_key: subscription.keys.auth,
      p_user_agent: subscription.userAgent || 'unknown',
    });

    if (error) {
      throw new Error(`Failed to save subscription: ${error.message}`);
    }

    if (typeof data !== 'string') throw new Error('Failed to save subscription: missing subscription ID');

    return NextResponse.json({
      success: true,
      message: 'Subscription saved successfully',
      subscriptionId: data
    });
  } catch (error) {
    console.error('Error saving subscription:', error);
    return NextResponse.json({
      success: false,
      error: error instanceof Error ? error.message : 'Failed to save subscription'
    }, { status: 500 });
  }
}

async function handleUnsubscribe(endpoint: string, principal: OrganizationPrincipal) {
  try {
    const { data, error } = await supabase
      .from("push_subscriptions")
      .update({ is_active: false })
      .eq("organization_id", principal.organizationId)
      .eq("application_user_id", principal.userId)
      .eq("endpoint", endpoint)
      .select("id");

    if (error) {
      throw new Error(`Failed to unsubscribe: ${error.message}`);
    }

    console.log("✅ Unsubscribed from push notifications");

    return NextResponse.json({
      success: true,
      matched: data.length > 0,
      message: "Unsubscribed successfully",
    });
  } catch (error) {
    console.error("Error unsubscribing:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Failed to unsubscribe",
      },
      { status: 500 },
    );
  }
}

async function handleSendNotification(notification: Record<string, unknown>, organizationId: string) {
  try {
    // Get all active subscriptions
    const { data: subscriptions, error } = await supabase
      .from('push_subscriptions')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('is_active', true);

    if (error) {
      throw new Error(`Failed to fetch subscriptions: ${error.message}`);
    }

    if (!subscriptions || subscriptions.length === 0) {
      return NextResponse.json({
        success: true,
        message: 'No active subscriptions',
        stats: { total: 0, successful: 0, failed: 0 }
      });
    }

    console.log(`📤 Sending notification to ${subscriptions.length} subscribers...`);

    const payload = JSON.stringify({
      title: notification.title || 'Komra Security',
      body: notification.body || 'New security alert',
      icon: notification.icon || '/images/icon-rounded-corners.png',
      badge: '/images/icon-rounded-corners.png',
      tag: notification.tag || 'komra-notification',
      data: notification.data || {},
      timestamp: Date.now()
    });

    let successful = 0;
    let failed = 0;

    // Send to all subscriptions
    const sendPromises = subscriptions.map(async (sub) => {
      try {
        const pushSubscription = {
          endpoint: sub.endpoint,
          keys: {
            p256dh: sub.p256dh_key,
            auth: sub.auth_key
          }
        };

        await webpush.sendNotification(pushSubscription, payload);
        successful++;
        console.log(`✅ Sent to: ${sub.endpoint.substring(0, 50)}...`);
      } catch (error: any) {
        failed++;
        console.error(`❌ Failed to send to ${sub.endpoint.substring(0, 50)}:`, error.message);
        
        // If subscription is invalid, mark as inactive
        if (error.statusCode === 410 || error.statusCode === 404) {
          const { error: deactivateError } = await supabase
            .from('push_subscriptions')
            .update({ is_active: false })
            .eq('organization_id', organizationId)
            .eq('id', sub.id);
          if (deactivateError) console.error('Unable to deactivate invalid subscription:', deactivateError);
        }
      }
    });

    await Promise.all(sendPromises);

    console.log(`📊 Notification stats: ${successful} successful, ${failed} failed`);

    return NextResponse.json({
      success: true,
      message: 'Notifications sent',
      stats: {
        total: subscriptions.length,
        successful,
        failed
      }
    });
  } catch (error) {
    console.error('Error sending notifications:', error);
    return NextResponse.json({
      success: false,
      error: error instanceof Error ? error.message : 'Failed to send notifications'
    }, { status: 500 });
  }
}

async function handleSecurityNotification(type: string, details: Record<string, unknown>, organizationId: string) {

  // Map notification types to user-friendly messages
  const notificationMap: Record<
    string,
    { title: string; body: string; icon: string }
  > = {
    critical_vulnerability: {
      title: "🚨 Critical Security Alert",
      body: `Critical vulnerability detected: ${details.cve || details.name || "Unknown CVE"}`,
      icon: "/images/icon-rounded-corners.png",
    },
    high_severity_threat: {
      title: "⚠️ High Severity Threat",
      body: `High severity threat on ${details.endpoint || "unknown endpoint"}`,
      icon: "/images/icon-rounded-corners.png",
    },
    system_offline: {
      title: "📴 System Offline",
      body: `System ${details.endpoint || "unknown"} has gone offline`,
      icon: "/images/icon-rounded-corners.png",
    },
    new_endpoint: {
      title: "🔍 New Endpoint Discovered",
      body: `New endpoint: ${details.endpoint || "unknown"}`,
      icon: "/images/icon-rounded-corners.png",
    },
    compliance_alert: {
      title: "📋 Compliance Alert",
      body: `Compliance violation: ${details.violation || "unknown violation"}`,
      icon: "/images/icon-rounded-corners.png",
    },
  };

  const notificationData = notificationMap[type] || {
    title: "Komra Security Alert",
    body: "New security event detected",
    icon: "/images/icon-rounded-corners.png",
  };

  // Send the notification
  return await handleSendNotification({
    ...notificationData,
    tag: type,
    data: details,
  }, organizationId);
}

export async function GET() {
  return NextResponse.json({
    success: true,
    message: "Komra Notifications API",
    version: "1.0.0",
    vapidPublicKey: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY,
    endpoints: {
      POST: {
        subscribe: "Subscribe to push notifications",
        unsubscribe: "Unsubscribe from push notifications",
        send: "Send notification to all subscribers",
        "trigger-security": "Trigger security notification",
      },
    },
  });
}