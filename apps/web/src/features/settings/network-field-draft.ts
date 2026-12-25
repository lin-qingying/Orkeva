// Compatibility names for the existing network consumer; the commit/validation
// ownership is shared with other settings fields.
export {
  createAcknowledgedFieldDraft as createNetworkFieldDraft,
  integerFieldDraft as integerNetworkField,
  textFieldDraft as textNetworkField,
  type AcknowledgedFieldDraft as NetworkFieldDraft,
} from '../../components/ui/acknowledged-field-draft';
