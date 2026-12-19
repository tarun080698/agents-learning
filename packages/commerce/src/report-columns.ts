import type { ReportPartner } from "@trip/protocol";

/*
 * How each partner's commission export maps onto a commission. Edit here when a partner renames a column. Header names
 * are matched without case, spaces or punctuation ("Booking Reference" = "booking_reference" = "bookingreference"); the
 * first alias found wins. These are our best reading of each partner's export and need checking against a real file.
 */

export type ReportField = "externalId" | "status" | "commission" | "booking" | "currency" | "clickRef" | "occurredAt" | "travelDate" | "advertiserId";

/** What a partner's status means: commission earned, a live booking (earned once the travel date has passed), or cancelled. */
export type StatusClass = "earned" | "booked" | "cancelled";

export interface ReportColumns {
  /** The partner the commission is recorded under (the same name our links use). */
  partner: string;
  columns: Record<ReportField, readonly string[]>;
  /** Status values (matched like headers). A status the map does not know is skipped, never guessed. */
  statuses: Record<string, StatusClass>;
  /** A "booked" row counts as earned once its travel date has passed (the partner pays after the activity). */
  bookedEarnsAfterTravel: boolean;
  /** Day order for dates like 03/04/2027 (ISO dates are always read as ISO). */
  dateOrder: "dmy" | "mdy";
  /** When the file has no currency column. null: such rows are skipped. */
  defaultCurrency: string | null;
}

export const REPORT_COLUMNS: Record<ReportPartner, ReportColumns> = {
  getyourguide: {
    partner: "getyourguide",
    columns: {
      externalId: ["Booking ID", "Booking reference", "Booking Ref", "Reference", "Order ID"],
      status: ["Status", "Booking status", "Commission status"],
      commission: ["Commission", "Commission amount", "Your commission", "Partner commission", "Earnings"],
      booking: ["Price", "Booking value", "Revenue", "Gross revenue", "Total price", "Amount"],
      currency: ["Currency", "Commission currency"],
      // Our click id goes out in GetYourGuide's `cmp` parameter, reported as the campaign.
      clickRef: ["Campaign", "cmp", "Campaign ID", "Sub ID"],
      occurredAt: ["Booking date", "Created at", "Booking created", "Date"],
      travelDate: ["Activity date", "Tour date", "Travel date", "Date of activity"],
      advertiserId: [],
    },
    statuses: {
      completed: "earned", paid: "earned", payable: "earned", approved: "earned", earned: "earned",
      confirmed: "booked", booked: "booked", active: "booked", pending: "booked", open: "booked",
      cancelled: "cancelled", canceled: "cancelled", rejected: "cancelled", declined: "cancelled", refunded: "cancelled", noshow: "cancelled",
    },
    bookedEarnsAfterTravel: true,
    dateOrder: "dmy",
    defaultCurrency: null,
  },
  viator: {
    partner: "viator",
    columns: {
      externalId: ["Booking Reference", "Booking Ref", "Booking ID", "Itinerary Number", "Itinerary ID"],
      status: ["Booking Status", "Status", "Commission Status"],
      commission: ["Commission", "Commission Amount", "Earnings", "Partner Commission"],
      booking: ["Gross Booking Value", "Total Price", "Booking Value", "Sale Amount", "Price"],
      currency: ["Currency", "Currency Code", "Commission Currency"],
      // Our click id goes out in Viator's `campaign` parameter.
      clickRef: ["Campaign", "Campaign Value", "Campaign ID", "Sub ID"],
      occurredAt: ["Booking Date", "Date Booked", "Transaction Date", "Date"],
      travelDate: ["Travel Date", "Tour Date", "Activity Date"],
      advertiserId: [],
    },
    statuses: {
      completed: "earned", travelled: "earned", traveled: "earned", paid: "earned", payable: "earned", approved: "earned",
      confirmed: "booked", booked: "booked", pending: "booked", amended: "booked", active: "booked",
      cancelled: "cancelled", canceled: "cancelled", rejected: "cancelled", declined: "cancelled", refunded: "cancelled",
    },
    bookedEarnsAfterTravel: true,
    dateOrder: "mdy",
    defaultCurrency: null,
  },
  // Awin: Booking.com's affiliate program. Rows from other advertisers are skipped when AWIN_BOOKING_MID is set.
  awin: {
    partner: "booking",
    columns: {
      externalId: ["Transaction ID", "Transaction Id", "ID"],
      status: ["Commission Status", "Status", "Transaction Status"],
      commission: ["Commission Amount", "Commission", "Publisher Commission"],
      booking: ["Sale Amount", "Order Value", "Amount"],
      currency: ["Currency", "Commission Currency", "Sale Currency"],
      clickRef: ["Click Ref", "Clickref", "Click Reference", "clickRef"],
      occurredAt: ["Transaction Date", "Date", "Click Date"],
      travelDate: [],
      advertiserId: ["Advertiser ID", "Advertiser Id", "Merchant ID", "Advertiser"],
    },
    // Awin's own lifecycle: pending until the advertiser approves (after the stay), declined if cancelled.
    statuses: { approved: "earned", paid: "earned", confirmed: "earned", pending: "booked", declined: "cancelled", deleted: "cancelled", rejected: "cancelled" },
    bookedEarnsAfterTravel: false,
    dateOrder: "dmy",
    defaultCurrency: null,
  },
};
