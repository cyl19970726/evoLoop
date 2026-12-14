// Exclude display and lifecycle metadata so pausing and resuming preserves the reviewed policy.
export const claimRoutePolicy = "(to_jsonb(r)-ARRAY['state','version','conversation_label','created_at','updated_at'])";

// A replacement binding cannot acquire a source that already has durable work.
export const noPriorSource = `NOT EXISTS (
  SELECT 1 FROM connector_route old
  WHERE old.provider=r.provider AND old.connection_id=r.connection_id AND old.conversation_id=r.conversation_id
    AND (EXISTS (SELECT 1 FROM connector_claim_attempt c WHERE c.project_id=old.project_id AND c.binding_id=old.binding_id AND c.delivery_id=$3
        AND NOT (c.project_id=r.project_id AND c.binding_id=r.binding_id AND c.retry_allowed))
      OR EXISTS (SELECT 1 FROM connector_transport_attempt t WHERE t.project_id=old.project_id AND t.binding_id=old.binding_id AND t.delivery_id=$3)
      OR EXISTS (SELECT 1 FROM connector_delivery_decision d WHERE d.project_id=old.project_id AND d.binding_id=old.binding_id AND d.delivery_id=$3)
      OR EXISTS (SELECT 1 FROM connector_message_link l WHERE l.project_id=old.project_id AND l.binding_id=old.binding_id AND l.delivery_id=$3)
      OR EXISTS (SELECT 1 FROM connector_unhandled_event u WHERE u.project_id=old.project_id AND u.binding_id=old.binding_id AND u.delivery_id=$3)))`;

export const retryClaimUpdate = `DO UPDATE SET retry_allowed=false, retry_route_version=CASE
  WHEN excluded.route_version>connector_claim_attempt.route_version THEN excluded.route_version
  ELSE connector_claim_attempt.retry_route_version END
  WHERE connector_claim_attempt.retry_allowed AND connector_claim_attempt.observed_at IS NULL
    AND COALESCE(connector_claim_attempt.retry_route_version,connector_claim_attempt.route_version)<=excluded.route_version
    AND connector_claim_attempt.claim_route_policy=excluded.claim_route_policy
    AND connector_claim_attempt.observed_pin IS NOT DISTINCT FROM excluded.observed_pin`;
