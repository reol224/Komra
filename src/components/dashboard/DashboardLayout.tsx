"use client";

import React, { useState, useEffect, useCallback, useMemo } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Shield,
  Activity,
  Users,
  Settings,
  Eye,
  Search,
  Bell,
  Database,
  Lock,
  Clock,
  RefreshCw,
  BellOff,
  Server,
  FileText,
  LogOut,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import {
  AgentInventoryStats,
  DashboardDataService,
} from "@/lib/dashboardDataService";
import { useNotifications } from "@/contexts/NotificationContext";
import { useSecurityNotifications } from "@/hooks/useSecurityNotifications";
import { useAuth, UserRole } from "@/contexts/AuthContext";
import EndpointLogSourceSettings from "./admin/EndpointLogSourceSettings";

// Import role-specific components
import AdminUserManagement from "./admin/AdminUserManagement";
import AdminSystemHealth from "./admin/AdminSystemHealth";
import AdminThreatSummary from "./admin/AdminThreatSummary";
import AdminAuditTrail from "./admin/AdminAuditTrail";
import AnalystThreatFeed from "./analyst/AnalystThreatFeed";
import AnalystIncidentResponse from "./analyst/AnalystIncidentResponse";
import AnalystInvestigation from "./analyst/AnalystInvestigation";
import AnalystReports from "./analyst/AnalystReports";

import ViewerSystemStatus from "./viewer/ViewerSystemStatus";
import ViewerAlerts from "./viewer/ViewerAlerts";
import ViewerCompliance from "./viewer/ViewerCompliance";
import DashboardSidebar from "./DashboardSidebar";

const DASHBOARD_NAV = {
  overview: { label: "Overview", icon: Shield },
  users: { label: "User Management", icon: Users },
  system: { label: "System Health", icon: Activity },
  audit: { label: "Audit Trail", icon: FileText },
  notifications: { label: "Notifications", icon: Bell },
  threats: { label: "Threat Feed", icon: Shield },
  incidents: { label: "Incident Response", icon: Activity },
  investigation: { label: "Investigation", icon: Search },
  reports: { label: "Reports", icon: FileText },
  status: { label: "System Status", icon: Activity },
  alerts: { label: "Alerts", icon: Bell },
  compliance: { label: "Compliance", icon: Shield },
} as const;

type DashboardTab = keyof typeof DASHBOARD_NAV;

const ROLE_TABS: Record<UserRole, DashboardTab[]> = {
  admin: ["overview", "users", "system", "audit", "notifications"],
  analyst: ["threats", "incidents", "investigation", "reports"],
  viewer: ["status", "alerts", "compliance"],
};

const DEFAULT_ROLE_TAB: Record<UserRole, DashboardTab> = {
  admin: "overview",
  analyst: "threats",
  viewer: "status",
};

/** Renders the role-specific dashboard and its administrator settings. */
export default function DashboardLayout() {
  const { signOut, user } = useAuth();
  const [selectedTab, setSelectedTab] = useState<string>(
    () => user?.role ? DEFAULT_ROLE_TAB[user.role] : DEFAULT_ROLE_TAB.admin,
  );
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isLogSourceSaving, setIsLogSourceSaving] = useState(false);
  const [inventoryStats, setInventoryStats] =
    useState<AgentInventoryStats | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [inventoryError, setInventoryError] = useState<string | null>(null);
  const [settings, setSettings] = useState({
    notifications: true,
  });

  const dashboardService = useMemo(() => new DashboardDataService(), []);

  const { permission, isSubscribed, requestPermission, subscribe } =
    useNotifications();
  const { triggerTestNotification } = useSecurityNotifications();

  useEffect(() => {
    if (!user?.role) return;
    setSelectedTab((currentTab) =>
      ROLE_TABS[user.role].some((tab) => tab === currentTab)
        ? currentTab
        : DEFAULT_ROLE_TAB[user.role],
    );
  }, [user?.role]);

  const loadDashboardData = useCallback(async () => {
    try {
      setIsLoading(true);
      setInventoryError(null);
      setInventoryStats(await dashboardService.getAgentInventoryStats());
    } catch (error) {
      console.error("Error loading agent inventory:", error);
      setInventoryError("Unable to load agent inventory. Check the database connection and try again.");
    } finally {
      setIsLoading(false);
    }
  }, [dashboardService]);

  useEffect(() => {
    void loadDashboardData();
  }, [loadDashboardData]);

  /** Updates a dashboard setting and requests browser permission when needed. */
  const handleSettingsChange = (key: string, value: boolean | string) => {
    setSettings((prev) => ({ ...prev, [key]: value }));

    if (key === "notifications" && value === true) {
      // Request notification permission when enabling notifications
      if ("Notification" in window && Notification.permission === "default") {
        Notification.requestPermission().then((permission) => {
          if (permission === "granted") {
            new Notification("Komra Security Dashboard", {
              body: "Push notifications enabled successfully",
              icon: "/favicon.ico",
            });
          }
        });
      }
    }

    console.log(`⚙️ Settings updated: ${key} = ${value}`);
  };

  /** Renders inventory totals or the appropriate loading/error state. */
  const renderInventoryOverview = () => (
    <>
      {inventoryError && (
        <p role="alert" className="text-sm text-destructive">
          {inventoryError}
        </p>
      )}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">
              Agent Endpoints
            </CardTitle>
            <Server className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">
              {isLoading
                ? "..."
                : inventoryError
                  ? "Unavailable"
                  : (inventoryStats?.totalEndpoints ?? 0)}
            </div>
            <p className="text-xs text-muted-foreground">
              Reporting to this Komra instance
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">
              Packages Reported
            </CardTitle>
            <Database className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">
              {isLoading
                ? "..."
                : inventoryError
                  ? "Unavailable"
                  : (inventoryStats?.reportedPackages ?? 0)}
            </div>
            <p className="text-xs text-muted-foreground">
              From each endpoint&apos;s latest scan
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">
              Services Observed
            </CardTitle>
            <Activity className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">
              {isLoading
                ? "..."
                : inventoryError
                  ? "Unavailable"
                  : (inventoryStats?.reportedServices ?? 0)}
            </div>
            <p className="text-xs text-muted-foreground">
              From each endpoint&apos;s latest scan
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">
              Latest Agent Scan
            </CardTitle>
            <Clock className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-lg font-bold break-words">
              {isLoading
                ? "..."
                : inventoryError
                  ? "Unavailable"
                  : inventoryStats?.latestCollection
                    ? new Date(inventoryStats.latestCollection).toLocaleString()
                    : "No scans yet"}
            </div>
            <p className="text-xs text-muted-foreground">Most recent endpoint report</p>
          </CardContent>
        </Card>
      </div>
    </>
  );

  /** Renders the administrator dashboard tabs and panels. */
  const renderAdminDashboard = () => (
    <div className="space-y-6">
      {renderInventoryOverview()}

        <TabsContent value="overview" className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <AdminThreatSummary />
            <AdminSystemHealth />
          </div>
        </TabsContent>

        <TabsContent value="users">
          <AdminUserManagement />
        </TabsContent>

        <TabsContent value="system">
          <AdminSystemHealth />
        </TabsContent>

        <TabsContent value="audit">
          <AdminAuditTrail />
        </TabsContent>

        <TabsContent value="notifications">
          <div className="space-y-6">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-lg font-semibold">
                  Push Notification Management
                </h3>
                <p className="text-sm text-muted-foreground">
                  Configure and manage push notifications for security events
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Badge
                  variant={
                    permission === "granted" && isSubscribed
                      ? "default"
                      : "secondary"
                  }
                >
                  {permission === "granted" && isSubscribed ? (
                    <>
                      <Bell className="h-3 w-3 mr-1" />
                      Active
                    </>
                  ) : (
                    <>
                      <BellOff className="h-3 w-3 mr-1" />
                      Inactive
                    </>
                  )}
                </Badge>

                {/* Notification Bell */}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    if (permission === "granted" && isSubscribed) {
                      triggerTestNotification();
                    } else {
                      requestPermission().then((granted) => {
                        if (granted) subscribe();
                      });
                    }
                  }}
                  className="flex items-center gap-1"
                >
                  {permission === "granted" && isSubscribed ? (
                    <>
                      <Bell className="h-4 w-4" />
                      Test Alert
                    </>
                  ) : (
                    <>
                      <BellOff className="h-4 w-4" />
                      Enable Alerts
                    </>
                  )}
                </Button>
              </div>
            </div>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Settings className="h-5 w-5" />
                  Notification Configuration
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-3">
                    <h4 className="font-medium">Browser Notifications</h4>
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <Label className="text-sm">Permission Status</Label>
                        <Badge
                          variant={
                            permission === "granted" ? "default" : "destructive"
                          }
                        >
                          {permission}
                        </Badge>
                      </div>
                      <div className="flex items-center justify-between">
                        <Label className="text-sm">Push Subscription</Label>
                        <Badge variant={isSubscribed ? "default" : "secondary"}>
                          {isSubscribed ? "Subscribed" : "Not Subscribed"}
                        </Badge>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-3">
                    <h4 className="font-medium">Service Worker</h4>
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <Label className="text-sm">Registration Status</Label>
                        <Badge variant="default">Active</Badge>
                      </div>
                      <div className="flex items-center justify-between">
                        <Label className="text-sm">Background Sync</Label>
                        <Badge variant="default">Enabled</Badge>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="pt-4 border-t">
                  <div className="flex gap-2">
                    <Button
                      onClick={() => {
                        if (permission === "granted" && isSubscribed) {
                          triggerTestNotification();
                        }
                      }}
                      disabled={permission !== "granted" || !isSubscribed}
                      variant="outline"
                    >
                      <Bell className="h-4 w-4 mr-2" />
                      Send Test Notification
                    </Button>
                    <Button
                      onClick={() => window.open("/notifications", "_blank")}
                      variant="outline"
                    >
                      <Settings className="h-4 w-4 mr-2" />
                      Advanced Settings
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>
        </TabsContent>
    </div>
  );

  /** Renders the analyst dashboard tabs and panels. */
  const renderAnalystDashboard = () => (
    <div className="space-y-6">
      {renderInventoryOverview()}

        <TabsContent value="threats">
          <AnalystThreatFeed />
        </TabsContent>

        <TabsContent value="incidents">
          <AnalystIncidentResponse />
        </TabsContent>

        <TabsContent value="investigation">
          <AnalystInvestigation />
        </TabsContent>

        <TabsContent value="reports">
          <AnalystReports />
        </TabsContent>
    </div>
  );

  /** Renders the viewer dashboard tabs and read-only panels. */
  const renderViewerDashboard = () => (
    <div className="space-y-6">
      {renderInventoryOverview()}

        <TabsContent value="status">
          <ViewerSystemStatus />
        </TabsContent>

        <TabsContent value="alerts">
          <ViewerAlerts />
        </TabsContent>

        <TabsContent value="compliance">
          <ViewerCompliance />
        </TabsContent>
    </div>
  );

  /** Renders the role-specific header control or icon. */
  const getRoleIcon = (role: string) => {
    switch (role) {
      case "admin":
        return (
          <Dialog open={isSettingsOpen} onOpenChange={(open) => {
            if (!isLogSourceSaving) setIsSettingsOpen(open);
          }}>
            <DialogTrigger asChild>
              <Button variant="ghost" size="sm" className="p-1" aria-label="Dashboard settings">
                <Settings className="h-4 w-4" />
              </Button>
            </DialogTrigger>
            <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <Settings className="h-5 w-5" />
                  Dashboard Settings
                </DialogTitle>
              </DialogHeader>
              <div className="space-y-6">
                {/* Push Notifications */}
                <div className="flex items-center justify-between">
                  <div className="space-y-0.5">
                    <Label className="flex items-center gap-2">
                      <Bell className="h-4 w-4" />
                      Push Notifications
                    </Label>
                    <p className="text-sm text-muted-foreground">
                      Receive browser notifications for critical security events
                    </p>
                  </div>
                  <Switch
                    checked={settings.notifications}
                    onCheckedChange={(checked) =>
                      handleSettingsChange("notifications", checked)
                    }
                  />
                </div>

                <EndpointLogSourceSettings onSavingChange={setIsLogSourceSaving} />

                <div className="pt-4 border-t flex gap-2">
                  <Button
                    onClick={() => {
                      loadDashboardData();
                      console.log("🔄 Manual refresh triggered");
                    }}
                    variant="outline"
                    className="flex-1"
                  >
                    <RefreshCw className="h-4 w-4 mr-2" />
                    Refresh Now
                  </Button>
                  <Button
                    onClick={() => setIsSettingsOpen(false)}
                    disabled={isLogSourceSaving}
                    className="flex-1"
                  >
                    Close
                  </Button>
                </div>
              </div>
            </DialogContent>
          </Dialog>
        );
      case "analyst":
        return <Search className="h-4 w-4" />;
      case "viewer":
        return <Eye className="h-4 w-4" />;
      default:
        return <Users className="h-4 w-4" />;
    }
  };

  /** Renders the badge describing the current dashboard role. */
  const getRoleBadge = (role: string) => {
    switch (role) {
      case "admin":
        return <Badge className="bg-red-700 text-white">Administrator</Badge>;
      case "analyst":
        return (
          <Badge className="bg-blue-700 text-white">Security Analyst</Badge>
        );
      case "viewer":
        return <Badge className="bg-green-700 text-white">Viewer</Badge>;
      default:
        return <Badge variant="outline">{role}</Badge>;
    }
  };

  return (
    <Tabs value={selectedTab} onValueChange={setSelectedTab} className="dashboard-theme min-h-screen bg-background text-foreground md:flex">
      <DashboardSidebar>
        <nav aria-label="Dashboard navigation" className="py-4">
          <p className="px-6 pb-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Main navigation
          </p>
          <TabsList aria-label="Dashboard sections" className="flex h-auto w-full justify-start gap-1 overflow-x-auto rounded-none bg-transparent p-0 md:flex-col md:items-stretch">
            {user && ROLE_TABS[user.role].map((tab) => {
              const { label, icon: Icon } = DASHBOARD_NAV[tab];
              return (
                <TabsTrigger
                  key={tab}
                  value={tab}
                  className="justify-start gap-3 rounded-none border-l-2 border-transparent px-6 py-3 text-slate-300 hover:bg-white/5 hover:text-white data-[state=active]:border-violet-400 data-[state=active]:bg-[#292052] data-[state=active]:text-white data-[state=active]:shadow-none"
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  {label}
                </TabsTrigger>
              );
            })}
          </TabsList>
        </nav>
      </DashboardSidebar>
      <div className="min-w-0 flex-1">
        <header className="flex min-h-16 flex-wrap items-center justify-between gap-3 border-b bg-card px-4 py-3 sm:px-6">
          <div>
            <h1 className="text-xl font-semibold">Komra Dashboard</h1>
            <p className="text-xs text-muted-foreground">
              Welcome back, {user?.full_name || user?.email || "there"}!
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {user && getRoleIcon(user.role)}
            {user && getRoleBadge(user.role)}
            <Button
              variant="outline"
              size="sm"
              onClick={async () => {
                if (await signOut()) window.location.href = "/";
              }}
              className="flex items-center gap-2"
            >
              <LogOut className="h-4 w-4" />
              Logout
            </Button>
          </div>
        </header>
        <main className="p-4 sm:p-6">
          {user?.role === "admin" && renderAdminDashboard()}
          {user?.role === "analyst" && renderAnalystDashboard()}
          {user?.role === "viewer" && renderViewerDashboard()}
          <div className="mt-8 rounded border bg-card p-4">
            <div className="flex items-center gap-2 text-sm">
              <Lock className="h-4 w-4 text-muted-foreground" />
              <span className="font-medium">Role-Based Access Control Active</span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Dashboard content is customized based on your role permissions.
              {user?.role === "admin" &&
                " You have full administrative access to all features."}
              {user?.role === "analyst" &&
                " You have access to investigation and analysis tools."}
              {user?.role === "viewer" &&
                " You have read-only access to system status and reports."}
            </p>
          </div>
        </main>
      </div>
    </Tabs>
  );
}
